package history

import (
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func cleanEnv() []string {
	res := []string{}
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "GIT_") {
			res = append(res, kv)
		}
	}
	return append(res, "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null", "LC_ALL=C")
}

func gitIn(t *testing.T, dir string, args ...string) string {
	t.Helper()

	cmd := exec.Command("git", append([]string{"--no-pager", "-c", "safe.directory=" + dir}, args...)...)
	cmd.Dir = dir
	cmd.Env = cleanEnv()
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "git %v: %s", args, out)
	return string(out)
}

func gitInit(t *testing.T, dir string) {
	t.Helper()

	gitIn(t, dir, "init", "--quiet", "--initial-branch="+initialBranch, ".")
}

func visibleFiles(root string) ([]string, error) {
	res := []string{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, relErr := filepath.Rel(root, p)
		if relErr != nil {
			return relErr
		}
		if rel == "." {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			res = append(res, filepath.ToSlash(rel))
		}
		return nil
	})
	return res, err
}

func newService(t *testing.T, tune ...func(*Config)) *Service {
	t.Helper()

	return serviceAt(t, t.TempDir(), tune...)
}

func serviceAt(t *testing.T, root string, tune ...func(*Config)) *Service {
	t.Helper()

	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	cfg := Config{Root: root, Files: func() ([]string, error) { return visibleFiles(root) }}
	for _, fn := range tune {
		fn(&cfg)
	}
	s, err := New(cfg)
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, s.Close()) })
	return s
}

func writeFile(t *testing.T, root, rel, content string) {
	t.Helper()

	full := filepath.Join(root, filepath.FromSlash(rel))
	require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
	require.NoError(t, os.WriteFile(full, []byte(content), 0o644))
}

func writeBoth(root, first, firstContent, second, secondContent string) error {
	if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(first)), []byte(firstContent), 0o644); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(root, filepath.FromSlash(second)), []byte(secondContent), 0o644)
}

func trackedPaths(t *testing.T, s *Service) []string {
	t.Helper()

	return splitNul([]byte(gitIn(t, s.Root(), "ls-files", "-z")))
}

func commitPaths(t *testing.T, s *Service, rev string) []string {
	t.Helper()

	res := splitNul([]byte(gitIn(t, s.Root(), "show", "--pretty=format:", "--name-only", "-z", rev)))
	for i := range res {
		res[i] = strings.TrimLeft(res[i], "\n")
	}
	slices.Sort(res)
	return res
}

func commitCount(t *testing.T, s *Service) int {
	t.Helper()

	if !s.hasHead(t.Context()) {
		return 0
	}
	count, err := strconv.Atoi(strings.TrimSpace(gitIn(t, s.Root(), "rev-list", "--count", "HEAD")))
	require.NoError(t, err)
	return count
}

func lockIndex(t *testing.T, s *Service) {
	t.Helper()

	require.NoError(t, os.WriteFile(filepath.Join(s.Root(), ".git", "index.lock"), nil, 0o644))
}

func unlockIndex(t *testing.T, s *Service) {
	t.Helper()

	require.NoError(t, os.Remove(filepath.Join(s.Root(), ".git", "index.lock")))
}

func record(t *testing.T, s *Service, op Op, files map[string]string) error {
	t.Helper()

	return s.Record(t.Context(), op, func() ([]string, error) {
		for rel, content := range files {
			writeFile(t, s.Root(), rel, content)
		}
		return nil, nil
	})
}

func TestNew(t *testing.T) {
	t.Run("initializes a repository in an empty root", func(t *testing.T) {
		// act
		s := newService(t)

		// assert
		assert.DirExists(t, filepath.Join(s.Root(), ".git"))
		assert.True(t, s.Enabled())
		assert.False(t, s.Degraded())
		assert.Equal(t, 0, commitCount(t, s))
	})

	t.Run("adopts a repository already rooted at the notes root", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, "old.md", "old\n")
		gitIn(t, root, "-c", "user.name=someone", "-c", "user.email=someone@example.com", "commit",
			"--quiet", "--allow-empty", "-m", "made earlier")

		// act
		s := serviceAt(t, root)

		// assert
		assert.Equal(t, 1, commitCount(t, s))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": "new\n"}))
		assert.Equal(t, 2, commitCount(t, s))
	})

	t.Run("refuses a root inside another repository", func(t *testing.T) {
		// arrange
		parent := t.TempDir()
		gitInit(t, parent)
		notes := filepath.Join(parent, "notes")
		require.NoError(t, os.MkdirAll(notes, 0o755))

		// act
		s, err := New(Config{Root: notes, Files: func() ([]string, error) { return visibleFiles(notes) }})

		// assert
		require.Error(t, err)
		assert.Nil(t, s)
		assert.ErrorIs(t, err, ErrInsideRepo)
		assert.NoDirExists(t, filepath.Join(notes, ".git"))
	})

	t.Run("refuses a configuration without a root", func(t *testing.T) {
		// act
		_, err := New(Config{Files: func() ([]string, error) { return nil, nil }})

		// assert
		require.Error(t, err)
	})

	t.Run("refuses a configuration without a file list", func(t *testing.T) {
		// act
		_, err := New(Config{Root: t.TempDir()})

		// assert
		require.Error(t, err)
	})

	t.Run("reports a missing git binary", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		t.Setenv("PATH", "")

		// act
		_, err := New(Config{Root: root, Files: func() ([]string, error) { return nil, nil }})

		// assert
		assert.ErrorIs(t, err, ErrNoGit)
	})
}

func TestServiceRecord(t *testing.T) {
	t.Run("commits the mutation under the actor", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		err := record(t, s, Op{Actor: "alex", Message: "save note.md", Paths: []string{"note.md"}},
			map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{"note.md"}, trackedPaths(t, s))

		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, "alex", entries[0].Actor)
		assert.Equal(t, "save note.md", entries[0].Message)
		assert.Equal(t, "note.md", entries[0].Path)
		assert.Equal(t, KindAdded, entries[0].Kind)

		content, err := s.Show(t.Context(), entries[0].Blob)
		require.NoError(t, err)
		assert.Equal(t, "# note\n", string(content))
		assert.Equal(t, committerName, strings.TrimSpace(gitIn(t, s.Root(), "log", "-1", "--format=%cn")))
	})

	t.Run("stages only the paths the operation names", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "untouched.md", "not mine\n")
		writeFile(t, s.Root(), "untouched.txt", "not mine either\n")

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"note.md"}, trackedPaths(t, s))
	})

	t.Run("merges the paths the mutation reports with the ones it was given", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		op := Op{Actor: "alex", Message: "upload an attachment", Paths: []string{"note.md"}}
		err := s.Record(t.Context(), op, func() ([]string, error) {
			writeFile(t, s.Root(), "note.md", "# note\n")
			writeFile(t, s.Root(), "note/image-1.png", "png\n")
			return []string{"note/image-1.png", "note/plain.txt", "../outside.png"}, nil
		})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"note.md", "note/image-1.png"}, trackedPaths(t, s))
	})

	t.Run("stages no folder, so nothing in it the operation did not name", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		op := Op{Actor: "alex", Message: "move a folder", Paths: []string{"old", "moved"}}
		err := s.Record(t.Context(), op, func() ([]string, error) {
			writeFile(t, s.Root(), "moved/.env", "TOKEN=abc123\n")
			writeFile(t, s.Root(), "moved/plan.md", "plan\n")
			return []string{"old/plan.md", "moved/plan.md"}, nil
		})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"moved/plan.md"}, trackedPaths(t, s))
	})

	t.Run("moves the hidden files of a folder along when it tracks ignored files", func(t *testing.T) {
		// arrange
		s := newService(t, func(cfg *Config) { cfg.TrackIgnored = true })
		op := Op{Actor: "alex", Paths: []string{"proj/.gitkeep", "proj/plan.md"}}
		require.NoError(t, record(t, s, op, map[string]string{"proj/.gitkeep": "", "proj/plan.md": "plan\n"}))
		require.NoError(t, os.MkdirAll(filepath.Join(s.Root(), "archive"), 0o755))

		// act
		op = Op{Actor: "alex", Message: "move a folder", Paths: []string{"proj", "archive/proj"}}
		err := s.Record(t.Context(), op, func() ([]string, error) {
			moved := []string{"proj/plan.md", "archive/proj/plan.md"}
			return moved, os.Rename(filepath.Join(s.Root(), "proj"), filepath.Join(s.Root(), "archive", "proj"))
		})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"archive/proj/.gitkeep", "archive/proj/plan.md"}, trackedPaths(t, s))
		assert.Equal(t, 2, commitCount(t, s))
	})

	t.Run("skips the commit when the mutation changed nothing", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "same\n"}))

		// act
		err := record(t, s, Op{Actor: "bob", Paths: []string{"note.md"}}, map[string]string{"note.md": "same\n"})

		// assert
		require.NoError(t, err)
		assert.Equal(t, 1, commitCount(t, s))
		assert.False(t, s.Degraded())
	})

	t.Run("returns the mutation error and records nothing", func(t *testing.T) {
		// arrange
		s := newService(t)
		failure := os.ErrPermission

		// act
		err := s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"note.md"}},
			func() ([]string, error) { return nil, failure })

		// assert
		assert.ErrorIs(t, err, failure)
		assert.Equal(t, 0, commitCount(t, s))
		assert.False(t, s.Degraded())
	})

	t.Run("records a deletion", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "# note\n"}))

		// act
		op := Op{Actor: "alex", Message: "delete note.md", Paths: []string{"note.md"}}
		err := s.Record(t.Context(), op, func() ([]string, error) {
			return nil, os.Remove(filepath.Join(s.Root(), "note.md"))
		})

		// assert
		require.NoError(t, err)
		assert.Empty(t, trackedPaths(t, s))

		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, KindDeleted, entries[0].Kind)
		assert.Empty(t, entries[0].Blob)

		content, err := s.Show(t.Context(), entries[1].Blob)
		require.NoError(t, err)
		assert.Equal(t, "# note\n", string(content))
	})

	t.Run("records a rename as one commit", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "# note\n"}))

		// act
		op := Op{Actor: "bob", Message: "move note.md", Paths: []string{"note.md", "moved.md"}}
		err := s.Record(t.Context(), op, func() ([]string, error) {
			return nil, os.Rename(filepath.Join(s.Root(), "note.md"), filepath.Join(s.Root(), "moved.md"))
		})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"moved.md"}, trackedPaths(t, s))
		assert.Equal(t, 2, commitCount(t, s))

		entries, err := s.Log(t.Context(), "moved.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, KindRenamed, entries[0].Kind)
		assert.Equal(t, "moved.md", entries[0].Path)
		assert.Equal(t, "note.md", entries[1].Path)
	})

	t.Run("records paths git would otherwise read as options or magic", func(t *testing.T) {
		// arrange
		s := newService(t)
		files := map[string]string{
			":colon.md":         "colon\n",
			"-dash.md":          "dash\n",
			"sub dir/b file.md": "spaces\n",
			"юникод/файл.md":    "unicode\n",
		}

		// act
		err := record(t, s, Op{Actor: "alex", Paths: slices.Collect(maps.Keys(files))}, files)

		// assert
		require.NoError(t, err)
		want := slices.Collect(maps.Keys(files))
		slices.Sort(want)
		assert.Equal(t, want, trackedPaths(t, s))

		entries, err := s.Log(t.Context(), ":colon.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, ":colon.md", entries[0].Path)
	})

	t.Run("versions a file of any type", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"notes.txt", "notes.md", "data.bin"}},
			map[string]string{"notes.txt": "plain\n", "notes.md": "markdown\n", "data.bin": "\x00\x01"})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"data.bin", "notes.md", "notes.txt"}, trackedPaths(t, s))
	})

	t.Run("leaves out a file the repository ignores and records the rest", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, ".gitignore", "*.log\n")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"build.log", "notes.md"}},
			map[string]string{"build.log": "noise\n", "notes.md": "markdown\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{"notes.md"}, trackedPaths(t, s))
	})

	t.Run("records nothing when every path is ignored", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, ".gitignore", "*.log\n")
		writeFile(t, root, "other.md", "untouched\n")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"build.log"}}, map[string]string{"build.log": "noise\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Empty(t, trackedPaths(t, s))
		assert.Equal(t, 0, commitCount(t, s))
	})

	t.Run("leaves out an ignored file whose name git would read as magic", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, ".gitignore", "/:x.log\n")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{":x.log", ":y.md"}},
			map[string]string{":x.log": "noise\n", ":y.md": "markdown\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{":y.md"}, trackedPaths(t, s))
	})

	t.Run("records an ignored file the repository already tracks", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, "build.log", "first\n")
		gitIn(t, root, "add", "build.log")
		gitIn(t, root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "by hand")
		writeFile(t, root, ".gitignore", "*.log\n")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"build.log"}}, map[string]string{"build.log": "second\n"})

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"build.log"}, commitPaths(t, s, "HEAD"))
	})

	t.Run("records a file outside the sparse checkout", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, "in/a.md", "first\n")
		writeFile(t, root, "out/b.md", "first\n")
		gitIn(t, root, "add", "-A")
		gitIn(t, root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "by hand")
		gitIn(t, root, "sparse-checkout", "set", "--cone", "in")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"in/a.md", "out/b.md"}},
			map[string]string{"in/a.md": "second\n", "out/b.md": "second\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{"in/a.md", "out/b.md"}, commitPaths(t, s, "HEAD"))
	})

	t.Run("fails on a file it cannot read even when the repository ignores errors", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root reads a file of any mode")
		}
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		gitIn(t, root, "config", "add.ignoreErrors", "true")
		s := serviceAt(t, root)

		// act
		err := s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"a.md", "b.md"}, Strict: true}, func() ([]string, error) {
			writeFile(t, root, "a.md", "readable\n")
			writeFile(t, root, "b.md", "unreadable\n")
			return nil, os.Chmod(filepath.Join(root, "b.md"), 0)
		})

		// assert
		require.Error(t, err)
		assert.True(t, s.Degraded())
		assert.Equal(t, 0, commitCount(t, s))
	})

	t.Run("refuses a path that escapes the root and never runs the mutation", func(t *testing.T) {
		// arrange
		s := newService(t)
		ran := false

		// act
		err := s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"../evil.md"}}, func() ([]string, error) {
			ran = true
			return nil, nil
		})

		// assert
		assert.ErrorIs(t, err, ErrBadPath)
		assert.False(t, ran)
	})

	t.Run("sanitizes an actor that would break the author line", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		err := record(t, s, Op{Actor: "ev<il>\nname", Paths: []string{"note.md"}}, map[string]string{"note.md": "x\n"})

		// assert
		require.NoError(t, err)
		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, "evilname", entries[0].Actor)
	})

	t.Run("names an empty actor", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		require.NoError(t, record(t, s, Op{Paths: []string{"note.md"}}, map[string]string{"note.md": "x\n"}))

		// assert
		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, fallbackActor, entries[0].Actor)
	})

	t.Run("fails a strict record when the commit fails", func(t *testing.T) {
		// arrange
		s := newService(t)
		lockIndex(t, s)

		// act
		op := Op{Actor: "token:ci", Message: "save note.md", Paths: []string{"note.md"}, Strict: true}
		err := record(t, s, op, map[string]string{"note.md": "# note\n"})

		// assert
		require.Error(t, err)
		assert.True(t, s.Degraded())
		assert.Equal(t, 0, commitCount(t, s))
		assert.FileExists(t, filepath.Join(s.Root(), "note.md"))
	})

	t.Run("keeps a best effort record and reports the service degraded", func(t *testing.T) {
		// arrange
		s := newService(t)
		lockIndex(t, s)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.True(t, s.Degraded())
		assert.Equal(t, 0, commitCount(t, s))
	})

	t.Run("folds the paths of a failed commit into the next one", func(t *testing.T) {
		// arrange
		s := newService(t)
		lockIndex(t, s)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"missed.md"}}, map[string]string{"missed.md": "missed\n"}))
		require.True(t, s.Degraded())
		unlockIndex(t, s)

		// act
		err := record(t, s, Op{Actor: "bob", Paths: []string{"next.md"}}, map[string]string{"next.md": "next\n"})

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{"missed.md", "next.md"}, trackedPaths(t, s))
	})

	t.Run("keeps every record with its own actor and its own paths", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "seed", Paths: []string{"shared.md"}}, map[string]string{"shared.md": "seed\n"}))

		firstInside, release := make(chan struct{}), make(chan struct{})
		secondCalled, secondRan := make(chan struct{}), make(chan struct{})
		firstDone, secondDone := make(chan error, 1), make(chan error, 1)

		// act
		go func() {
			op := Op{Actor: "alice", Message: "alice saves", Paths: []string{"shared.md", "alice.md"}}
			firstDone <- s.Record(t.Context(), op, func() ([]string, error) {
				close(firstInside)
				<-release
				return nil, writeBoth(s.Root(), "shared.md", "alice\n", "alice.md", "a\n")
			})
		}()
		<-firstInside

		go func() {
			op := Op{Actor: "bob", Message: "bob saves", Paths: []string{"shared.md", "bob.md"}}
			close(secondCalled)
			secondDone <- s.Record(t.Context(), op, func() ([]string, error) {
				close(secondRan)
				return nil, writeBoth(s.Root(), "shared.md", "bob\n", "bob.md", "b\n")
			})
		}()
		<-secondCalled

		select {
		case <-secondRan:
			t.Fatal("the second record mutated while the first was still inside its own")
		case <-time.After(100 * time.Millisecond):
		}
		close(release)

		// assert
		require.NoError(t, <-firstDone)
		require.NoError(t, <-secondDone)

		entries, err := s.Log(t.Context(), "shared.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 3)
		assert.Equal(t, []string{"bob", "alice", "seed"}, []string{entries[0].Actor, entries[1].Actor, entries[2].Actor})

		assert.Equal(t, []string{"bob.md", "shared.md"}, commitPaths(t, s, entries[0].Rev))
		assert.Equal(t, []string{"alice.md", "shared.md"}, commitPaths(t, s, entries[1].Rev))

		bob, err := s.Show(t.Context(), entries[0].Blob)
		require.NoError(t, err)
		assert.Equal(t, "bob\n", string(bob))
		alice, err := s.Show(t.Context(), entries[1].Blob)
		require.NoError(t, err)
		assert.Equal(t, "alice\n", string(alice))
	})

	t.Run("never runs a hook the repository already carries", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		marker := filepath.Join(root, "hook-ran")
		writeFile(t, root, ".git/hooks/pre-commit", "#!/bin/sh\ntouch "+marker+"\nexit 1\n")
		require.NoError(t, os.Chmod(filepath.Join(root, ".git", "hooks", "pre-commit"), 0o755))
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}, Strict: true}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.NoFileExists(t, marker)
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("never runs a filter the repository already carries", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		marker := filepath.Join(t.TempDir(), "filter-ran")
		writeFile(t, root, ".gitattributes", "* filter=evil\n")
		script := filepath.Join(t.TempDir(), "clean.sh")
		require.NoError(t, os.WriteFile(script, []byte("#!/bin/sh\ntouch "+marker+"\ncat\n"), 0o700))
		config := filepath.Join(root, ".git", "config")
		current, readErr := os.ReadFile(config)
		require.NoError(t, readErr)
		hostile := "[filter \"evil\"]\n\tclean = " + script + "\n"
		require.NoError(t, os.WriteFile(config, append(current, hostile...), 0o600))
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}, Strict: true}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.NoFileExists(t, marker)
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("never runs a hook from a directory the repository planted for us", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		marker := filepath.Join(t.TempDir(), "hook-ran")
		writeFile(t, root, ".git/scrawl-no-hooks/pre-commit", "#!/bin/sh\ntouch "+marker+"\nexit 1\n")
		require.NoError(t, os.Chmod(filepath.Join(root, ".git", "scrawl-no-hooks", "pre-commit"), 0o755))
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}, Strict: true}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.NoFileExists(t, marker)
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("neutralizes a filter even when the attributes file already mentions the unset", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		marker := filepath.Join(t.TempDir(), "filter-ran")
		script := filepath.Join(t.TempDir(), "clean.sh")
		require.NoError(t, os.WriteFile(script, []byte("#!/bin/sh\ntouch "+marker+"\ncat\n"), 0o700))
		writeFile(t, root, ".gitattributes", "* filter=evil\n")
		config := filepath.Join(root, ".git", "config")
		current, readErr := os.ReadFile(config)
		require.NoError(t, readErr)
		hostile := "[filter \"evil\"]\n\tclean = " + script + "\n"
		require.NoError(t, os.WriteFile(config, append(current, hostile...), 0o600))
		writeFile(t, root, ".git/info/attributes", "# "+inertAttr+"\n* filter=evil\n")
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}, Strict: true}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.NoFileExists(t, marker)
	})

	t.Run("never writes its attributes through a symlink the repository planted", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		outside := filepath.Join(t.TempDir(), "outside")
		require.NoError(t, os.WriteFile(outside, []byte("original\n"), 0o600))
		require.NoError(t, os.MkdirAll(filepath.Join(root, ".git", "info"), 0o750))
		require.NoError(t, os.Symlink(outside, filepath.Join(root, ".git", "info", "attributes")))

		// act
		serviceAt(t, root)

		// assert
		kept, err := os.ReadFile(outside)
		require.NoError(t, err)
		assert.Equal(t, "original\n", string(kept))
	})

	t.Run("never runs the fsmonitor the repository configures", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		marker := filepath.Join(t.TempDir(), "fsmonitor-ran")
		script := filepath.Join(t.TempDir(), "fsmonitor.sh")
		require.NoError(t, os.WriteFile(script, []byte("#!/bin/sh\ntouch "+marker+"\nexit 1\n"), 0o700))
		config := filepath.Join(root, ".git", "config")
		current, readErr := os.ReadFile(config)
		require.NoError(t, readErr)
		hostile := "[core]\n\tfsmonitor = " + script + "\n"
		require.NoError(t, os.WriteFile(config, append(current, hostile...), 0o600))
		s := serviceAt(t, root)

		// act
		err := record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}, Strict: true}, map[string]string{"note.md": "# note\n"})

		// assert
		require.NoError(t, err)
		assert.NoFileExists(t, marker)
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("a disabled service only runs the mutation", func(t *testing.T) {
		// arrange
		var s *Service
		ran := false

		// act
		err := s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"note.md"}}, func() ([]string, error) {
			ran = true
			return nil, nil
		})

		// assert
		require.NoError(t, err)
		assert.True(t, ran)
		assert.False(t, s.Enabled())
		assert.False(t, s.Degraded())
		assert.Empty(t, s.Root())
	})
}

func TestServiceReconcile(t *testing.T) {
	t.Run("imports the baseline", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "one.md", "one\n")
		writeFile(t, s.Root(), "sub/two.md", "two\n")
		writeFile(t, s.Root(), "notes.txt", "plain\n")
		writeFile(t, s.Root(), ".hidden/secret.md", "secret\n")

		// act
		err := s.Reconcile(t.Context(), "scrawl")

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"notes.txt", "one.md", "sub/two.md"}, trackedPaths(t, s))

		entries, err := s.Log(t.Context(), "one.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, baselineMessage, entries[0].Message)
		assert.Equal(t, "scrawl", entries[0].Actor)
	})

	t.Run("leaves out what the repository ignores", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		gitInit(t, root)
		writeFile(t, root, ".gitignore", "*.log\n")
		writeFile(t, root, "one.md", "one\n")
		writeFile(t, root, "build.log", "noise\n")
		s := serviceAt(t, root)

		// act
		err := s.Reconcile(t.Context(), "scrawl")

		// assert
		require.NoError(t, err)
		assert.False(t, s.Degraded())
		assert.Equal(t, []string{"one.md"}, trackedPaths(t, s))
	})

	t.Run("commits nothing when everything is already recorded", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "one.md", "one\n")
		require.NoError(t, s.Reconcile(t.Context(), "scrawl"))

		// act
		err := s.Reconcile(t.Context(), "scrawl")

		// assert
		require.NoError(t, err)
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("records a change made outside the app", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "one.md", "one\n")
		require.NoError(t, s.Reconcile(t.Context(), "scrawl"))
		writeFile(t, s.Root(), "one.md", "changed by somebody else\n")

		// act
		err := s.Reconcile(t.Context(), "external")

		// assert
		require.NoError(t, err)
		entries, err := s.Log(t.Context(), "one.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, "external", entries[0].Actor)
		assert.Equal(t, reconcileMessage, entries[0].Message)
		assert.Equal(t, KindModified, entries[0].Kind)
	})

	t.Run("records a file deleted outside the app", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "one.md", "one\n")
		writeFile(t, s.Root(), "two.md", "two\n")
		require.NoError(t, s.Reconcile(t.Context(), "scrawl"))
		require.NoError(t, os.Remove(filepath.Join(s.Root(), "one.md")))

		// act
		err := s.Reconcile(t.Context(), "external")

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"two.md"}, trackedPaths(t, s))

		entries, err := s.Log(t.Context(), "one.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, KindDeleted, entries[0].Kind)
	})

	t.Run("leaves a tracked file the store stopped reporting but still holds", func(t *testing.T) {
		// arrange
		root := t.TempDir()
		reported := true
		s := serviceAt(t, root, func(c *Config) {
			c.Files = func() ([]string, error) {
				all, err := visibleFiles(root)
				if err != nil || reported {
					return all, err
				}
				return slices.DeleteFunc(all, func(p string) bool { return p == "one.md" }), nil
			}
		})
		writeFile(t, root, "one.md", "one\n")
		require.NoError(t, s.Reconcile(t.Context(), "scrawl"))

		// act
		reported = false
		err := s.Reconcile(t.Context(), "external")

		// assert
		require.NoError(t, err)
		assert.Equal(t, []string{"one.md"}, trackedPaths(t, s))
		assert.Equal(t, 1, commitCount(t, s))
	})

	t.Run("reports a failed reconcile", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "one.md", "one\n")
		lockIndex(t, s)

		// act
		err := s.Reconcile(t.Context(), "scrawl")

		// assert
		require.Error(t, err)
		assert.True(t, s.Degraded())
	})

	t.Run("a disabled service does nothing", func(t *testing.T) {
		// arrange
		var s *Service

		// act & assert
		require.NoError(t, s.Reconcile(t.Context(), "scrawl"))
	})
}

func TestServiceLog(t *testing.T) {
	t.Run("is empty on an unborn HEAD", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		entries, err := s.Log(t.Context(), "note.md", 0)

		// assert
		require.NoError(t, err)
		assert.Empty(t, entries)
	})

	t.Run("is empty for a path history never held", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "x\n"}))

		// act
		entries, err := s.Log(t.Context(), "other.md", 0)

		// assert
		require.NoError(t, err)
		assert.Empty(t, entries)
	})

	t.Run("honors the limit", func(t *testing.T) {
		// arrange
		s := newService(t)
		for _, content := range []string{"one\n", "two\n", "three\n"} {
			require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": content}))
		}

		// act
		entries, err := s.Log(t.Context(), "note.md", 2)

		// assert
		require.NoError(t, err)
		assert.Len(t, entries, 2)
	})

	t.Run("carries the revision, the time and the short hash", func(t *testing.T) {
		// arrange
		s := newService(t)
		before := time.Now().Add(-time.Minute)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "x\n"}))

		// act
		entries, err := s.Log(t.Context(), "note.md", 0)

		// assert
		require.NoError(t, err)
		require.Len(t, entries, 1)
		assert.Equal(t, localHead(t, s.Root()), entries[0].Rev)
		assert.True(t, strings.HasPrefix(entries[0].Rev, entries[0].Short))
		assert.Less(t, len(entries[0].Short), len(entries[0].Rev),
			"--no-abbrev applies to %h too, so a short hash taken from git is the full one")
		assert.WithinRange(t, entries[0].At, before, time.Now().Add(time.Minute))
	})

	t.Run("names the blob before each change, and none before the first", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "one\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "two\n"}))

		// act
		entries, err := s.Log(t.Context(), "note.md", 0)

		// assert
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, []string{entries[1].Blob, ""}, []string{entries[0].Before, entries[1].Before})
		assert.Equal(t, []string{"note.md", "note.md"}, []string{entries[0].From, entries[1].From})
	})

	t.Run("names the old path and its blob before a rename", func(t *testing.T) {
		// arrange
		s := newService(t)
		text := "line one\nline two\nline three\nline four\n"
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": text}))
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"old.md", "new.md"}}, func() ([]string, error) {
			if err := os.Rename(filepath.Join(s.Root(), "old.md"), filepath.Join(s.Root(), "new.md")); err != nil {
				return nil, err
			}
			return nil, os.WriteFile(filepath.Join(s.Root(), "new.md"), []byte(text+"line five\n"), 0o644)
		}))

		// act
		entries, err := s.Log(t.Context(), "new.md", 0)

		// assert
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, []Kind{KindRenamed, KindAdded}, []Kind{entries[0].Kind, entries[1].Kind})
		assert.Equal(t, []string{entries[1].Blob, ""}, []string{entries[0].Before, entries[1].Before})
		assert.Equal(t, []string{"old.md", "old.md"}, []string{entries[0].From, entries[1].From})
	})

	t.Run("names no blob before a copy, which is a new note", func(t *testing.T) {
		// arrange
		s := newService(t)
		gitIn(t, s.Root(), "config", "diff.renames", "copies")
		text := "line one\nline two\nline three\nline four\n"
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": text}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md", "b.md"}},
			map[string]string{"a.md": text + "line five\n", "b.md": text}))

		// act
		entries, err := s.Log(t.Context(), "b.md", 0)

		// assert
		require.NoError(t, err)
		require.Len(t, entries, 2)
		assert.Equal(t, []Kind{KindAdded, KindAdded}, []Kind{entries[0].Kind, entries[1].Kind})
		assert.Equal(t, []string{"", ""}, []string{entries[0].Before, entries[1].Before})
	})

	t.Run("refuses a path that escapes the root", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		_, err := s.Log(t.Context(), "../outside.md", 0)

		// assert
		assert.ErrorIs(t, err, ErrBadPath)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Log(t.Context(), "note.md", 0)

		// assert
		assert.ErrorIs(t, err, ErrDisabled)
	})
}

func TestServiceVersion(t *testing.T) {
	t.Run("resolves the blob the commit recorded for the path", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		rev := localHead(t, s.Root())

		// act
		blob, err := s.Version(t.Context(), rev, "a.md")

		// assert
		require.NoError(t, err)
		content, showErr := s.Show(t.Context(), blob)
		require.NoError(t, showErr)
		assert.Equal(t, "first\n", string(content))
	})

	t.Run("refuses a commit that never touched the path", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"b.md"}}, map[string]string{"b.md": "other\n"}))
		latest := localHead(t, s.Root())

		// act
		_, err := s.Version(t.Context(), latest, "a.md")

		// assert
		require.ErrorIs(t, err, ErrNoVersion)
	})

	t.Run("reads the version from before a rename under its historical path", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": "before\n"}))
		before := localHead(t, s.Root())
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"old.md", "new.md"}}, func() ([]string, error) {
			return nil, os.Rename(filepath.Join(s.Root(), "old.md"), filepath.Join(s.Root(), "new.md"))
		}))

		// act
		blob, err := s.Version(t.Context(), before, "old.md")

		// assert
		require.NoError(t, err)
		content, showErr := s.Show(t.Context(), blob)
		require.NoError(t, showErr)
		assert.Equal(t, "before\n", string(content))
	})

	t.Run("resolves a deletion to no content", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"a.md"}}, func() ([]string, error) {
			return nil, os.Remove(filepath.Join(s.Root(), "a.md"))
		}))
		rev := localHead(t, s.Root())

		// act
		blob, err := s.Version(t.Context(), rev, "a.md")

		// assert
		require.NoError(t, err)
		assert.Empty(t, blob)
	})

	t.Run("refuses anything that is not an object id", func(t *testing.T) {
		// act
		_, err := newService(t).Version(t.Context(), "HEAD", "a.md")

		// assert
		require.Error(t, err)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Version(t.Context(), strings.Repeat("a1b2c3d4", 5), "a.md")

		// assert
		require.ErrorIs(t, err, ErrDisabled)
	})
}

func TestServiceChange(t *testing.T) {
	content := func(t *testing.T, s *Service, blob string) string {
		t.Helper()
		if blob == "" {
			return ""
		}
		data, err := s.Show(t.Context(), blob)
		require.NoError(t, err)
		return string(data)
	}

	t.Run("an edit is the version before and the version after", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "second\n"}))

		// act
		got, err := s.Change(t.Context(), localHead(t, s.Root()), "a.md")

		// assert
		require.NoError(t, err)
		assert.Equal(t, "a.md", got.From)
		assert.Equal(t, "first\n", content(t, s, got.Before))
		assert.Equal(t, "second\n", content(t, s, got.After))
	})

	t.Run("the first version has nothing before it", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))

		// act
		got, err := s.Change(t.Context(), localHead(t, s.Root()), "a.md")

		// assert
		require.NoError(t, err)
		assert.Empty(t, got.Before)
		assert.Equal(t, "first\n", content(t, s, got.After))
	})

	t.Run("a rename names the path the version before lived under", func(t *testing.T) {
		// arrange
		s := newService(t)
		text := "line one\nline two\nline three\nline four\n"
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": text}))
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"old.md", "new.md"}}, func() ([]string, error) {
			if err := os.Rename(filepath.Join(s.Root(), "old.md"), filepath.Join(s.Root(), "new.md")); err != nil {
				return nil, err
			}
			return nil, os.WriteFile(filepath.Join(s.Root(), "new.md"), []byte(text+"line five\n"), 0o644)
		}))

		// act
		got, err := s.Change(t.Context(), localHead(t, s.Root()), "new.md")

		// assert
		require.NoError(t, err)
		assert.Equal(t, "old.md", got.From)
		assert.Equal(t, text, content(t, s, got.Before))
		assert.Equal(t, text+"line five\n", content(t, s, got.After))
	})

	t.Run("a deletion has nothing after it", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"a.md"}}, func() ([]string, error) {
			return nil, os.Remove(filepath.Join(s.Root(), "a.md"))
		}))

		// act
		got, err := s.Change(t.Context(), localHead(t, s.Root()), "a.md")

		// assert
		require.NoError(t, err)
		assert.Equal(t, "first\n", content(t, s, got.Before))
		assert.Empty(t, got.After)
	})

	t.Run("refuses a commit that never touched the path", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"b.md"}}, map[string]string{"b.md": "other\n"}))

		// act
		_, err := s.Change(t.Context(), localHead(t, s.Root()), "a.md")

		// assert
		require.ErrorIs(t, err, ErrNoVersion)
	})

	t.Run("refuses a path history never held", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))

		// act
		_, err := s.Change(t.Context(), localHead(t, s.Root()), "missing.md")

		// assert
		require.ErrorIs(t, err, ErrNoVersion)
	})

	t.Run("refuses anything that is not an object id", func(t *testing.T) {
		// act
		_, err := newService(t).Change(t.Context(), "HEAD", "a.md")

		// assert
		require.Error(t, err)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Change(t.Context(), strings.Repeat("a", 40), "a.md")

		// assert
		require.ErrorIs(t, err, ErrDisabled)
	})
}

func TestServiceShow(t *testing.T) {
	t.Run("reads the version from before a rename", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "first\n"}))
		op := Op{Actor: "alex", Paths: []string{"note.md", "moved.md"}}
		require.NoError(t, s.Record(t.Context(), op, func() ([]string, error) {
			return nil, os.Rename(filepath.Join(s.Root(), "note.md"), filepath.Join(s.Root(), "moved.md"))
		}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"moved.md"}}, map[string]string{"moved.md": "second\n"}))

		entries, err := s.Log(t.Context(), "moved.md", 0)
		require.NoError(t, err)
		require.Len(t, entries, 3)

		// act
		oldest, err := s.Show(t.Context(), entries[2].Blob)

		// assert
		require.NoError(t, err)
		assert.Equal(t, "first\n", string(oldest))
		assert.Equal(t, "note.md", entries[2].Path)
	})

	t.Run("refuses anything that is not an object id", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act & assert
		for _, blob := range []string{"", "HEAD", "HEAD:note.md", "--help", strings.Repeat("z", 40)} {
			_, err := s.Show(t.Context(), blob)
			assert.Error(t, err, "blob %q", blob)
		}
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Show(t.Context(), strings.Repeat("a", 40))

		// assert
		assert.ErrorIs(t, err, ErrDisabled)
	})
}

func TestServiceDiff(t *testing.T) {
	t.Run("diffs the first commit, which has no parent", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "first\n"}))
		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)

		// act
		diff, err := s.Diff(t.Context(), entries[0].Rev, entries[0].Path)

		// assert
		require.NoError(t, err)
		assert.True(t, strings.HasPrefix(diff, "diff --git "), "got %q", diff)
		assert.Contains(t, diff, "+first")
		assert.Contains(t, diff, "new file mode")
	})

	t.Run("diffs a later commit against its parent", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": "first\n"}))
		require.NoError(t, record(t, s, Op{Actor: "bob", Paths: []string{"note.md"}}, map[string]string{"note.md": "second\n"}))
		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)

		// act
		diff, err := s.Diff(t.Context(), entries[0].Rev, entries[0].Path)

		// assert
		require.NoError(t, err)
		assert.Contains(t, diff, "-first")
		assert.Contains(t, diff, "+second")
	})

	t.Run("leaves out the files of a folder the file replaced at its path", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "vault/.env", "TOKEN=abc123\n")
		writeFile(t, s.Root(), "vault/plan.md", "plan\n")
		gitIn(t, s.Root(), "add", "-A")
		gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "folder")
		require.NoError(t, os.RemoveAll(filepath.Join(s.Root(), "vault")))
		writeFile(t, s.Root(), "vault", "a file now\n")
		gitIn(t, s.Root(), "add", "-A")
		gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "file")
		blob, err := s.Version(t.Context(), localHead(t, s.Root()), "vault")
		require.NoError(t, err)

		// act
		diff, err := s.Diff(t.Context(), localHead(t, s.Root()), "vault")

		// assert
		require.NoError(t, err)
		want := "diff --git a/vault b/vault\nnew file mode 100644\nindex 0000000.." + blob[:7] +
			"\n--- /dev/null\n+++ b/vault\n@@ -0,0 +1 @@\n+a file now\n"
		assert.Equal(t, want, diff)
	})

	t.Run("shows no hidden file of the folder renamed onto the path", func(t *testing.T) {
		// arrange
		s := newService(t)
		writeFile(t, s.Root(), "vault/.env", "TOKEN=abc123\nHOST=example.com\nPORT=8080\nUSER=alex\n")
		gitIn(t, s.Root(), "add", "-A")
		gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "folder")
		require.NoError(t, os.RemoveAll(filepath.Join(s.Root(), "vault")))
		writeFile(t, s.Root(), "vault", "HOST=example.com\nPORT=8080\nUSER=alex\n")
		gitIn(t, s.Root(), "add", "-A")
		gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "file")
		blob, err := s.Version(t.Context(), localHead(t, s.Root()), "vault")
		require.NoError(t, err)

		// act
		diff, err := s.Diff(t.Context(), localHead(t, s.Root()), "vault")

		// assert
		require.NoError(t, err)
		want := "diff --git a/vault b/vault\nnew file mode 100644\nindex 0000000.." + blob[:7] +
			"\n--- /dev/null\n+++ b/vault\n@@ -0,0 +1,3 @@\n+HOST=example.com\n+PORT=8080\n+USER=alex\n"
		assert.Equal(t, want, diff)
	})

	t.Run("refuses anything that is not an object id", func(t *testing.T) {
		// arrange
		s := newService(t)

		// act
		_, err := s.Diff(t.Context(), "HEAD", "note.md")

		// assert
		require.Error(t, err)
	})

	t.Run("refuses a patch over its cap", func(t *testing.T) {
		// arrange
		s := newService(t)
		content := strings.Repeat("row,value\n", maxDiffBytes/10+1)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"note.md"}}, map[string]string{"note.md": content}))
		entries, err := s.Log(t.Context(), "note.md", 0)
		require.NoError(t, err)

		// act
		_, err = s.Diff(t.Context(), entries[0].Rev, entries[0].Path)

		// assert
		assert.ErrorIs(t, err, ErrOutputCap)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Diff(t.Context(), strings.Repeat("a", 40), "note.md")

		// assert
		assert.ErrorIs(t, err, ErrDisabled)
	})
}

func TestCleanPath(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "plain path", in: "note.md", want: "note.md"},
		{name: "nested path", in: "sub/note.md", want: "sub/note.md"},
		{name: "current directory prefix", in: "./note.md", want: "note.md"},
		{name: "inner traversal", in: "sub/../note.md", want: "note.md"},
		{name: "leading colon", in: ":note.md", want: ":note.md"},
		{name: "leading dash", in: "-note.md", want: "-note.md"},
		{name: "empty", in: ""},
		{name: "root", in: "."},
		{name: "absolute", in: "/etc/passwd"},
		{name: "escaping", in: "../outside.md"},
		{name: "git directory", in: ".git/config"},
		{name: "nul byte", in: "note\x00.md"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			got, err := cleanPath(tc.in)

			// assert
			if tc.want == "" {
				assert.ErrorIs(t, err, ErrBadPath)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tc.want, got)
		})
	}
}

func TestIdent(t *testing.T) {
	tests := []struct {
		name  string
		actor string
		want  string
	}{
		{name: "plain", actor: "alex", want: "alex <alex@" + actorDomain + ">"},
		{name: "token", actor: "token:ci", want: "token:ci <token:ci@" + actorDomain + ">"},
		{name: "two words", actor: "Alex P", want: "Alex P <Alex-P@" + actorDomain + ">"},
		{name: "angle brackets", actor: "ev<il>", want: "evil <evil@" + actorDomain + ">"},
		{name: "newline", actor: "alex\nbob", want: "alexbob <alexbob@" + actorDomain + ">"},
		{name: "empty", actor: "", want: fallbackActor + " <" + fallbackActor + "@" + actorDomain + ">"},
		{name: "only spaces", actor: "   ", want: fallbackActor + " <" + fallbackActor + "@" + actorDomain + ">"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act & assert
			assert.Equal(t, tc.want, ident(tc.actor))
		})
	}
}

func TestServiceUndo(t *testing.T) {
	lines := "one\ntwo\nthree\nfour\nfive\nsix\nseven\n"

	t.Run("the last change gives back the text before it", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "at home\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "at work\n"}))

		// act
		got, err := s.Undo(t.Context(), localHead(t, s.Root()), "a.md", []byte("at work\n"))

		// assert
		require.NoError(t, err)
		assert.Equal(t, "at home\n", string(got))
	})

	t.Run("an older change is taken out and the later ones stay", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}},
			map[string]string{"a.md": strings.Replace(lines, "two", "TWO", 1)}))
		undone := localHead(t, s.Root())
		later := strings.Replace(strings.Replace(lines, "two", "TWO", 1), "six", "SIX", 1)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": later}))

		// act
		got, err := s.Undo(t.Context(), undone, "a.md", []byte(later))

		// assert
		require.NoError(t, err)
		assert.Equal(t, strings.Replace(lines, "six", "SIX", 1), string(got))
	})

	t.Run("the text on disk is merged, not the last version", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}},
			map[string]string{"a.md": strings.Replace(lines, "two", "TWO", 1)}))
		onDisk := strings.Replace(strings.Replace(lines, "two", "TWO", 1), "seven", "SEVEN", 1)

		// act
		got, err := s.Undo(t.Context(), localHead(t, s.Root()), "a.md", []byte(onDisk))

		// assert
		require.NoError(t, err)
		assert.Equal(t, strings.Replace(lines, "seven", "SEVEN", 1), string(got))
	})

	t.Run("refuses a change whose lines were edited again later", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}},
			map[string]string{"a.md": strings.Replace(lines, "two", "TWO", 1)}))
		undone := localHead(t, s.Root())
		later := strings.Replace(lines, "two", "Two!", 1)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": later}))

		// act
		_, err := s.Undo(t.Context(), undone, "a.md", []byte(later))

		// assert
		require.ErrorIs(t, err, ErrUndoConflict)
	})

	t.Run("a change made under the old name of a renamed note", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}},
			map[string]string{"old.md": strings.Replace(lines, "two", "TWO", 1)}))
		undone := localHead(t, s.Root())
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"old.md", "new.md"}}, func() ([]string, error) {
			return nil, os.Rename(filepath.Join(s.Root(), "old.md"), filepath.Join(s.Root(), "new.md"))
		}))

		// act
		got, err := s.Undo(t.Context(), undone, "old.md", []byte(strings.Replace(lines, "two", "TWO", 1)))

		// assert
		require.NoError(t, err)
		assert.Equal(t, lines, string(got))
	})

	t.Run("a rename with an edit takes out the edit under the new name", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"old.md"}}, map[string]string{"old.md": lines}))
		edited := lines + "eight\n"
		require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"old.md", "new.md"}}, func() ([]string, error) {
			if err := os.Rename(filepath.Join(s.Root(), "old.md"), filepath.Join(s.Root(), "new.md")); err != nil {
				return nil, err
			}
			return nil, os.WriteFile(filepath.Join(s.Root(), "new.md"), []byte(edited), 0o644)
		}))

		// act
		got, err := s.Undo(t.Context(), localHead(t, s.Root()), "new.md", []byte(edited))

		// assert
		require.NoError(t, err)
		assert.Equal(t, lines, string(got))
	})

	t.Run("a change already gone from the text on disk leaves the text as it is", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}},
			map[string]string{"a.md": strings.Replace(lines, "two", "TWO", 1)}))
		undone := localHead(t, s.Root())
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))

		// act
		got, err := s.Undo(t.Context(), undone, "a.md", []byte(lines))

		// assert
		require.NoError(t, err)
		assert.Equal(t, lines, string(got))
	})

	t.Run("a failure of git is no conflict", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}},
			map[string]string{"a.md": strings.Replace(lines, "two", "TWO", 1)}))
		change, err := s.Change(t.Context(), localHead(t, s.Root()), "a.md")
		require.NoError(t, err)
		require.NoError(t, os.Remove(filepath.Join(s.Root(), ".git", "objects", change.Before[:2], change.Before[2:])))

		// act
		_, err = s.Undo(t.Context(), localHead(t, s.Root()), "a.md", []byte(strings.Replace(lines, "two", "TWO", 1)))

		// assert
		require.Error(t, err)
		assert.NotErrorIs(t, err, ErrUndoConflict)
	})

	t.Run("refuses a version with no change of text", func(t *testing.T) {
		tests := []struct {
			name   string
			second func(t *testing.T, s *Service)
			path   string
		}{
			{name: "the first version", path: "a.md", second: func(*testing.T, *Service) {}},
			{name: "a deletion", path: "a.md", second: func(t *testing.T, s *Service) {
				t.Helper()
				require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"a.md"}}, func() ([]string, error) {
					return nil, os.Remove(filepath.Join(s.Root(), "a.md"))
				}))
			}},
			{name: "a rename alone", path: "b.md", second: func(t *testing.T, s *Service) {
				t.Helper()
				require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"a.md", "b.md"}}, func() ([]string, error) {
					return nil, os.Rename(filepath.Join(s.Root(), "a.md"), filepath.Join(s.Root(), "b.md"))
				}))
			}},
		}
		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				// arrange
				s := newService(t)
				require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": lines}))
				tc.second(t, s)

				// act
				_, err := s.Undo(t.Context(), localHead(t, s.Root()), tc.path, []byte(lines))

				// assert
				require.ErrorIs(t, err, ErrNothingToUndo)
			})
		}
	})

	t.Run("refuses a commit that never touched the path", func(t *testing.T) {
		// arrange
		s := newService(t)
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": "first\n"}))
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"b.md"}}, map[string]string{"b.md": "other\n"}))

		// act
		_, err := s.Undo(t.Context(), localHead(t, s.Root()), "a.md", []byte("first\n"))

		// assert
		require.ErrorIs(t, err, ErrNoVersion)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Undo(t.Context(), strings.Repeat("a", 40), "a.md", nil)

		// assert
		require.ErrorIs(t, err, ErrDisabled)
	})
}

func TestServiceReadsNoFolder(t *testing.T) {
	s := newService(t)
	writeFile(t, s.Root(), "vault/.env", "TOKEN=abc123\n")
	writeFile(t, s.Root(), "vault/plan.md", "plan\n")
	gitIn(t, s.Root(), "add", "-A")
	gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "by hand")
	added := localHead(t, s.Root())
	require.NoError(t, s.Record(t.Context(), Op{Actor: "alex", Paths: []string{"vault/.env", "vault/plan.md"}}, func() ([]string, error) {
		return nil, os.RemoveAll(filepath.Join(s.Root(), "vault"))
	}))
	removed := localHead(t, s.Root())

	t.Run("lists no version of a deleted folder", func(t *testing.T) {
		// act
		entries, err := s.Log(t.Context(), "vault", 0)

		// assert
		require.NoError(t, err)
		assert.Empty(t, entries)
	})

	t.Run("finds no version of a deleted folder", func(t *testing.T) {
		// act
		_, err := s.Version(t.Context(), added, "vault")

		// assert
		require.ErrorIs(t, err, ErrNoVersion)
	})

	for _, rev := range []string{added, removed} {
		t.Run("finds no change of a deleted folder at "+rev, func(t *testing.T) {
			// act
			_, err := s.Change(t.Context(), rev, "vault")

			// assert
			require.ErrorIs(t, err, ErrNoVersion)
		})
	}
}

func TestServiceReadsNoSymlink(t *testing.T) {
	s := newService(t)
	commit := func(msg string) string {
		gitIn(t, s.Root(), "add", "-A")
		gitIn(t, s.Root(), "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", msg)
		return localHead(t, s.Root())
	}
	link := filepath.Join(s.Root(), "link.txt")
	require.NoError(t, os.Symlink("/etc/secret", link))
	linked := commit("link by hand")
	require.NoError(t, os.Remove(link))
	writeFile(t, s.Root(), "link.txt", "text\n")
	replaced := commit("file by hand")
	blob := strings.TrimSpace(gitIn(t, s.Root(), "rev-parse", replaced+":link.txt"))

	t.Run("the version of a symlink has no blob", func(t *testing.T) {
		// act
		got, err := s.Change(t.Context(), linked, "link.txt")

		// assert
		require.NoError(t, err)
		assert.Equal(t, Change{From: "link.txt"}, got)
	})

	t.Run("a file in place of a symlink has nothing before it", func(t *testing.T) {
		// act
		got, err := s.Change(t.Context(), replaced, "link.txt")

		// assert
		require.NoError(t, err)
		assert.Equal(t, Change{After: blob, From: "link.txt"}, got)
	})

	t.Run("the list carries no blob of a symlink", func(t *testing.T) {
		// act
		entries, err := s.Log(t.Context(), "link.txt", 0)

		// assert
		require.NoError(t, err)
		blobs := make([]string, 0, len(entries))
		for _, ent := range entries {
			blobs = append(blobs, ent.Before+"/"+ent.Blob)
		}
		assert.Equal(t, []string{"/" + blob, "/"}, blobs)
	})

	t.Run("the patch of a symlink is empty", func(t *testing.T) {
		// act
		got, err := s.Diff(t.Context(), linked, "link.txt")

		// assert
		require.NoError(t, err)
		assert.Empty(t, got)
	})
}

func TestServiceSize(t *testing.T) {
	t.Run("reads the size of a blob", func(t *testing.T) {
		// arrange
		s := newService(t)
		content := "first\n"
		require.NoError(t, record(t, s, Op{Actor: "alex", Paths: []string{"a.md"}}, map[string]string{"a.md": content}))
		blob, err := s.Version(t.Context(), localHead(t, s.Root()), "a.md")
		require.NoError(t, err)

		// act
		size, err := s.Size(t.Context(), blob)

		// assert
		require.NoError(t, err)
		assert.Equal(t, int64(len(content)), size)
	})

	t.Run("refuses anything that is not an object id", func(t *testing.T) {
		// act
		_, err := newService(t).Size(t.Context(), "HEAD")

		// assert
		require.Error(t, err)
	})

	t.Run("a disabled service reports it", func(t *testing.T) {
		// arrange
		var s *Service

		// act
		_, err := s.Size(t.Context(), strings.Repeat("a1b2c3d4", 5))

		// assert
		require.ErrorIs(t, err, ErrDisabled)
	})
}
