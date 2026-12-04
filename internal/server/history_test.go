package server

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/aleksey925/scrawl/internal/history"
	"github.com/aleksey925/scrawl/internal/store"
)

func oid(pair string) string { return strings.Repeat(pair, 20) }

func gitBlobID(data []byte, idLen int) string {
	h := blobHash(int64(len(data)), idLen)
	h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}

type undoCall struct {
	rev     string
	path    string
	current []byte
}

type fakeHistory struct {
	degraded bool
	failWith error
	entries  []history.Entry
	blobs    map[string][]byte
	sizes    map[string]int64
	before   map[string]history.Change
	diff     string
	diffErr  error
	readErr  error
	undone   []byte
	undoErr  error
	undos    []undoCall

	unpublished bool
	pushFails   error
	syncErr     string
	unsynced    history.Unsynced
	refused     bool
	retrying    bool
	pushing     bool
	syncReads   int

	remote     bool
	diverged   bool
	divergence history.Divergence
	resetErr   error
	backup     history.ResetResult
	resets     []history.ResetOp

	ops      []history.Op
	reported [][]string
}

func (f *fakeHistory) Enabled() bool     { return true }
func (f *fakeHistory) Degraded() bool    { return f.degraded }
func (f *fakeHistory) Unpublished() bool { return f.unpublished }

func (f *fakeHistory) SyncState() history.SyncState {
	f.syncReads++
	return history.SyncState{Unpublished: f.unpublished, Error: f.syncErr, Unsynced: f.unsynced, Diverged: f.diverged, Refused: f.refused, Retrying: f.retrying, Pushing: f.pushing}
}

func (f *fakeHistory) Remote() bool { return f.remote }

func (f *fakeHistory) CheckDivergence(context.Context) (history.Divergence, error) {
	return f.divergence, f.resetErr
}

func (f *fakeHistory) ResetToRemote(_ context.Context, op history.ResetOp) (history.ResetResult, error) {
	if f.resetErr != nil {
		return history.ResetResult{}, f.resetErr
	}
	f.resets = append(f.resets, op)
	return f.backup, nil
}

func (f *fakeHistory) Record(_ context.Context, op history.Op, mutate func() ([]string, error)) error {
	paths, err := mutate()
	if err != nil {
		return err
	}
	f.ops = append(f.ops, op)
	f.reported = append(f.reported, paths)
	if f.failWith != nil {
		f.degraded = true
		if op.Strict {
			return f.failWith
		}
		return nil
	}
	if f.pushFails != nil {
		f.unpublished = true
		if op.Strict {
			return fmt.Errorf("history: %w: %w", history.ErrNotPublished, f.pushFails)
		}
	}
	return nil
}

func (f *fakeHistory) Log(context.Context, string, int) ([]history.Entry, error) {
	return f.entries, f.readErr
}

func (f *fakeHistory) Version(_ context.Context, rev, p string) (string, error) {
	if f.readErr != nil {
		return "", f.readErr
	}
	for _, ent := range f.entries {
		if ent.Rev == rev && ent.Path == p {
			return ent.Blob, nil
		}
	}
	return "", history.ErrNoVersion
}

func (f *fakeHistory) Change(ctx context.Context, rev, p string) (history.Change, error) {
	blob, err := f.Version(ctx, rev, p)
	if err != nil {
		return history.Change{}, err
	}
	res, ok := f.before[rev]
	if !ok {
		res.From = p
	}
	res.After = blob
	return res, nil
}

func (f *fakeHistory) Show(_ context.Context, blob string) ([]byte, error) {
	if f.readErr != nil {
		return nil, f.readErr
	}
	data, ok := f.blobs[blob]
	if !ok {
		return nil, fmt.Errorf("no blob %s", blob)
	}
	return data, nil
}

func (f *fakeHistory) Size(ctx context.Context, blob string) (int64, error) {
	if size, ok := f.sizes[blob]; ok {
		return size, nil
	}
	data, err := f.Show(ctx, blob)
	return int64(len(data)), err
}

func (f *fakeHistory) Diff(context.Context, string, string) (string, error) {
	if f.diffErr != nil {
		return "", f.diffErr
	}
	return f.diff, f.readErr
}

func (f *fakeHistory) Undo(ctx context.Context, rev, p string, current []byte) ([]byte, error) {
	if _, err := f.Version(ctx, rev, p); err != nil {
		return nil, err
	}
	f.undos = append(f.undos, undoCall{rev: rev, path: p, current: current})
	return f.undone, f.undoErr
}

func (f *fakeHistory) messages() []string {
	res := make([]string, 0, len(f.ops))
	for _, op := range f.ops {
		res = append(res, op.Message)
	}
	return res
}

func (f *fakeHistory) given() [][]string {
	res := make([][]string, 0, len(f.ops))
	for _, op := range f.ops {
		res = append(res, op.Paths)
	}
	return res
}

func TestAPIHistoryList(t *testing.T) {
	// arrange
	entry := history.Entry{
		Rev: oid("a1"), Short: oid("a1")[:7], Blob: oid("b2"), Before: oid("b1"), From: "index.md",
		Actor: "token:agent", Message: "save index.md", Path: "index.md",
		Kind: history.KindModified, At: time.Date(2024, time.March, 1, 10, 30, 0, 0, time.UTC),
	}
	ts := newTestServer(t, testOpts{history: &fakeHistory{degraded: true, entries: []history.Entry{entry}}})
	onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
	require.NoError(t, err)

	// act
	resp, body := ts.json(t, request{path: "/api/history/index.md"})

	// assert
	assert.Equal(t, http.StatusOK, resp.status)
	assert.Equal(t, map[string]any{
		"path":     "index.md",
		"rev":      store.Rev(onDisk),
		"text":     true,
		"degraded": true,
		"entries": []any{map[string]any{
			"rev":        entry.Rev,
			"short":      entry.Short,
			"blob":       entry.Blob,
			"actor":      entry.Actor,
			"message":    entry.Message,
			"path":       entry.Path,
			"kind":       string(entry.Kind),
			"at":         entry.At.Format(time.RFC3339),
			"restorable": true,
			"undoable":   true,
		}},
	}, body)
}

func TestAPIHistoryRestorable(t *testing.T) {
	now := []byte("# Now\n\ntext on disk\n")
	tests := []struct {
		name  string
		entry history.Entry
		write []byte
		want  bool
	}{
		{name: "a deletion holds nothing to write back",
			entry: history.Entry{Rev: oid("a1"), Path: "note.md", Kind: history.KindDeleted}, write: now},
		{name: "the version the file is now changes nothing",
			entry: history.Entry{Rev: oid("a1"), Blob: gitBlobID(now, 40), Path: "note.md", Kind: history.KindModified}, write: now},
		{name: "a sha-256 repository is compared in its own hash",
			entry: history.Entry{Rev: oid("a1"), Blob: gitBlobID(now, 64), Path: "note.md", Kind: history.KindModified}, write: now},
		{name: "an older version with other content",
			entry: history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "note.md", Kind: history.KindModified},
			write: now, want: true},
		{name: "the last commit, after an edit on disk not committed yet",
			entry: history.Entry{Rev: oid("a1"), Blob: gitBlobID(now, 40), Path: "note.md", Kind: history.KindModified},
			write: []byte("# Now\n\nedited since\n"), want: true},
		{name: "any version with content of a file no longer on disk",
			entry: history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "note.md", Kind: history.KindModified}, want: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			ts := newTestServer(t, testOpts{history: &fakeHistory{entries: []history.Entry{tc.entry}}})
			if tc.write != nil {
				require.NoError(t, os.WriteFile(filepath.Join(ts.root, "note.md"), tc.write, 0o600))
			}

			// act
			resp, body := ts.json(t, request{path: "/api/history/note.md"})

			// assert
			require.Equal(t, http.StatusOK, resp.status)
			listed, ok := body["entries"].([]any)
			require.True(t, ok)
			require.Len(t, listed, 1)
			got, ok := listed[0].(map[string]any)
			require.True(t, ok)
			assert.Equal(t, tc.want, got["restorable"])
		})
	}
}

func TestAPIHistoryUndoable(t *testing.T) {
	tests := []struct {
		name  string
		entry history.Entry
		want  bool
	}{
		{name: "an edit has text before and after it",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), From: "note.md", Path: "note.md", Kind: history.KindModified},
			want:  true},
		{name: "the first version has nothing before it",
			entry: history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "note.md", Kind: history.KindAdded}},
		{name: "a deletion has nothing after it",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Path: "note.md", Kind: history.KindDeleted}},
		{name: "a rename alone changed no text",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b2"), Blob: oid("b2"), Path: "note.md", Kind: history.KindRenamed}},
		{name: "an edited rename from a hidden file shows no text before it",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), From: ".hidden.md", Path: "note.md", Kind: history.KindRenamed}},
		{name: "an edited rename from a text file",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), From: "note.txt", Path: "note.md", Kind: history.KindRenamed},
			want:  true},
		{name: "an edited rename from a picture has no text to merge",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), From: "note.png", Path: "note.md", Kind: history.KindRenamed}},
		{name: "an edited rename from another note",
			entry: history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), From: "old.md", Path: "note.md", Kind: history.KindRenamed},
			want:  true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			ts := newTestServer(t, testOpts{history: &fakeHistory{entries: []history.Entry{tc.entry}}})
			require.NoError(t, os.WriteFile(filepath.Join(ts.root, "note.md"), []byte("# Now\n"), 0o600))

			// act
			resp, body := ts.json(t, request{path: "/api/history/note.md"})

			// assert
			require.Equal(t, http.StatusOK, resp.status)
			listed, ok := body["entries"].([]any)
			require.True(t, ok)
			require.Len(t, listed, 1)
			got, ok := listed[0].(map[string]any)
			require.True(t, ok)
			assert.Equal(t, tc.want, got["undoable"])
		})
	}
}

func TestBlobHashIsGits(t *testing.T) {
	// arrange
	data := []byte("hello\n")
	sha1Hash, sha256Hash := blobHash(int64(len(data)), 40), blobHash(int64(len(data)), 64)

	// act
	sha1Hash.Write(data)
	sha256Hash.Write(data)

	// assert
	assert.Equal(t, []string{
		"ce013625030ba8dba906f756967f9e9ca394464a",
		"2cf8d83d9ee29543b34a87727421fdecb7e3f3a183d337639025de576db9ebb4",
	}, []string{hex.EncodeToString(sha1Hash.Sum(nil)), hex.EncodeToString(sha256Hash.Sum(nil))})
}

func TestAPIHistoryVersion(t *testing.T) {
	saved := []byte("# the old one\n")
	version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "index.md", Kind: history.KindModified}
	deletion := history.Entry{Rev: oid("c3"), Path: "index.md", Kind: history.KindDeleted}
	fake := &fakeHistory{
		entries: []history.Entry{version, deletion},
		blobs:   map[string][]byte{version.Blob: saved, oid("f6"): []byte("# the first one\n")},
		before: map[string]history.Change{
			deletion.Rev: {Before: version.Blob, From: "index.md"},
		},
		diff: "diff --git a/index.md b/index.md\n+the old one\n",
	}
	ts := newTestServer(t, testOpts{history: fake})

	t.Run("carries the content, the patch and the compared blocks of the version", func(t *testing.T) {
		// act
		resp, body := ts.json(t, request{path: "/api/history/index.md?rev=" + version.Rev})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, map[string]any{
			"path":    version.Path,
			"rev":     version.Rev,
			"type":    "markdown",
			"content": string(saved),
			"diff":    fake.diff,
			"changes": []any{map[string]any{
				"kind": "added",
				"new":  map[string]any{"html": "<h1>the old one</h1>", "start": float64(1), "end": float64(1)},
			}},
		}, body)
	})

	t.Run("compares the version with the one before it", func(t *testing.T) {
		// arrange
		edit := history.Entry{Rev: oid("d4"), Blob: oid("b2"), Path: "index.md", Kind: history.KindModified}
		other := newTestServer(t, testOpts{history: &fakeHistory{
			entries: []history.Entry{edit},
			blobs:   fake.blobs,
			before:  map[string]history.Change{edit.Rev: {Before: oid("f6"), From: "index.md"}},
		}})

		// act
		resp, body := other.json(t, request{path: "/api/history/index.md?rev=" + edit.Rev})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, []any{map[string]any{
			"kind": "changed",
			"old": map[string]any{
				"html": `<h1>the <del class="diff-del">first</del> one</h1>`, "start": float64(1), "end": float64(1),
			},
			"new": map[string]any{
				"html": `<h1>the <ins class="diff-ins">old</ins> one</h1>`, "start": float64(1), "end": float64(1),
			},
			"inline": map[string]any{
				"html":  `<h1>the <del class="diff-del">first</del> <ins class="diff-ins">old</ins> one</h1>`,
				"start": float64(1), "end": float64(1),
			},
		}}, body["changes"])
	})

	t.Run("reads a version moved out of a hidden file as written from nothing", func(t *testing.T) {
		// arrange
		moved := history.Entry{Rev: oid("e5"), Blob: oid("b2"), Path: "index.md", Kind: history.KindRenamed}
		other := newTestServer(t, testOpts{history: &fakeHistory{
			entries: []history.Entry{moved},
			blobs:   fake.blobs,
			before:  map[string]history.Change{moved.Rev: {Before: oid("f6"), From: ".draft.md"}},
		}})

		// act
		resp, body := other.json(t, request{path: "/api/history/index.md?rev=" + moved.Rev})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.NotContains(t, body, "before_size")
		assert.Equal(t, []any{map[string]any{
			"kind": "added",
			"new":  map[string]any{"html": "<h1>the old one</h1>", "start": float64(1), "end": float64(1)},
		}}, body["changes"])
	})

	t.Run("leaves out the content of a deletion, which recorded none", func(t *testing.T) {
		// act
		resp, body := ts.json(t, request{path: "/api/history/index.md?rev=" + deletion.Rev})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.NotContains(t, body, "content")
		assert.Equal(t, []any{map[string]any{
			"kind": "removed",
			"old":  map[string]any{"html": "<h1>the old one</h1>", "start": float64(1), "end": float64(1)},
		}}, body["changes"])
	})

	t.Run("keeps the patch of a version too large to compare", func(t *testing.T) {
		// arrange
		huge := history.Entry{Rev: oid("a7"), Blob: oid("b8"), Path: "index.md", Kind: history.KindModified}
		other := newTestServer(t, testOpts{history: &fakeHistory{
			entries: []history.Entry{huge},
			blobs:   map[string][]byte{huge.Blob: bytes.Repeat([]byte("a"), maxRenderBytes+1)},
			diff:    fake.diff,
		}})

		// act
		resp, body := other.json(t, request{path: "/api/history/index.md?rev=" + huge.Rev})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, fake.diff, body["diff"])
		assert.NotContains(t, body, "changes")
	})

	t.Run("reads the version of the pair and not a blob the query names", func(t *testing.T) {
		// arrange
		secret := history.Entry{Rev: oid("d4"), Blob: oid("e5"), Path: "guide.md", Kind: history.KindModified}
		leaky := &fakeHistory{
			entries: []history.Entry{version, secret},
			blobs:   map[string][]byte{version.Blob: saved, secret.Blob: []byte("TOKEN=abc123\n")},
		}
		other := newTestServer(t, testOpts{history: leaky})

		// act
		resp, body := other.json(t, request{
			path: "/api/history/index.md?rev=" + version.Rev + "&blob=" + secret.Blob,
		})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, string(saved), body["content"])
	})

	t.Run("refuses a revision that never touched the path", func(t *testing.T) {
		// act
		resp, body := ts.json(t, request{path: "/api/history/guide.md?rev=" + version.Rev})

		// assert
		assert.Equal(t, http.StatusNotFound, resp.status)
		assert.Equal(t, "no such version", body["error"])
	})

	t.Run("reports a repository that cannot be read", func(t *testing.T) {
		// arrange
		broken := newTestServer(t, testOpts{history: &fakeHistory{readErr: errors.New("git exploded")}})

		// act
		resp, body := broken.json(t, request{path: "/api/history/index.md?rev=" + version.Rev})

		// assert
		assert.Equal(t, http.StatusInternalServerError, resp.status)
		assert.Equal(t, "history is unavailable", body["error"])
	})
}

func TestAPIHistoryRestore(t *testing.T) {
	restored := []byte("# the old one\n")
	version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "index.md", Kind: history.KindModified}
	newFake := func() *fakeHistory {
		return &fakeHistory{entries: []history.Entry{version}, blobs: map[string][]byte{version.Blob: restored}}
	}

	t.Run("writes the old version back through the store", func(t *testing.T) {
		// arrange
		fake := newFake()
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body: jsonBody(t, versionWriteRequest{
				Rev: current["rev"].(string), Version: version.Rev, From: version.Path,
			}),
		})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, "index.md", body["path"])
		assert.Equal(t, store.Rev(restored), body["rev"])
		assert.Equal(t, false, body["history_degraded"])

		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, restored, onDisk)
		assert.Equal(t, []history.Op{{Actor: "anonymous", Message: "restore index.md", Paths: []string{"index.md"}}},
			fake.ops)
	})

	t.Run("takes the version of the pair and not a blob the body names", func(t *testing.T) {
		// arrange
		fake := newFake()
		secret := oid("e5")
		fake.blobs[secret] = []byte("TOKEN=abc123\n")
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body: jsonBody(t, map[string]string{
				"rev": current["rev"].(string), "version": version.Rev, "from": version.Path, "blob": secret,
			}),
		})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, restored, onDisk)
	})

	t.Run("refuses a version that does not belong to the path", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: newFake()})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body: jsonBody(t, versionWriteRequest{
				Rev: current["rev"].(string), Version: oid("9f"), From: version.Path,
			}),
		})

		// assert
		assert.Equal(t, http.StatusNotFound, resp.status)
		assert.Equal(t, "no such version", body["error"])
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, current["content"], string(onDisk))
	})

	t.Run("refuses a version larger than a save would take", func(t *testing.T) {
		// arrange
		huge := history.Entry{Rev: oid("f0"), Blob: oid("0e"), Path: "index.md", Kind: history.KindModified}
		fake := newFake()
		fake.entries = append(fake.entries, huge)
		fake.blobs[huge.Blob] = bytes.Repeat([]byte("a"), maxEditableFile+1)
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body: jsonBody(t, versionWriteRequest{
				Rev: current["rev"].(string), Version: huge.Rev, From: huge.Path,
			}),
		})

		// assert
		assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
		assert.Equal(t, "file is too large", body["error"])
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, current["content"], string(onDisk))
	})

	t.Run("refuses a revision that is no longer the one on disk", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: newFake()})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body: jsonBody(t, versionWriteRequest{
				Rev: "written-by-somebody-else", Version: version.Rev, From: version.Path,
			}),
		})

		// assert
		assert.Equal(t, http.StatusPreconditionFailed, resp.status)
		assert.Equal(t, "conflict", body["error"])
		assert.Equal(t, current["rev"], body["current_rev"])
		assert.Equal(t, current["content"], body["current_content"])
	})

	t.Run("is refused in read-only mode", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{readOnly: true, history: newFake()})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/index.md",
			body:   jsonBody(t, versionWriteRequest{Version: version.Rev, From: version.Path}),
		})

		// assert
		assert.Equal(t, http.StatusForbidden, resp.status)
		assert.Equal(t, "read-only mode, writing is disabled", body["error"])
	})

	t.Run("is refused for a read-only token", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{withAuth: true, history: newFake()})

		// act
		resp, body := ts.json(t, request{
			method:  http.MethodPost,
			path:    "/api/history/restore/index.md",
			body:    jsonBody(t, versionWriteRequest{Version: version.Rev, From: version.Path}),
			headers: map[string]string{"Authorization": "Bearer " + testReadToken},
		})

		// assert
		assert.Equal(t, http.StatusForbidden, resp.status)
		assert.Equal(t, "read-only token, writing is disabled", body["error"])
	})
}

func TestAPIHistoryUndo(t *testing.T) {
	undone := []byte("# the text without the change\n")
	version := history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), Path: "index.md", Kind: history.KindModified}
	newFake := func() *fakeHistory {
		return &fakeHistory{
			entries: []history.Entry{version},
			undone:  undone,
			blobs:   map[string][]byte{version.Blob: []byte("# the text with the change\n")},
		}
	}
	undo := func(t *testing.T, ts *testServer, req versionWriteRequest) (response, map[string]any) {
		t.Helper()
		return ts.json(t, request{method: http.MethodPost, path: "/api/history/undo/index.md", body: jsonBody(t, req)})
	}

	t.Run("merges the text on disk and writes the result through the store", func(t *testing.T) {
		// arrange
		fake := newFake()
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: version.Rev, From: version.Path})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, store.Rev(undone), body["rev"])
		assert.Equal(t, []undoCall{{rev: version.Rev, path: version.Path, current: []byte(current["content"].(string))}},
			fake.undos)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, undone, onDisk)
		assert.Equal(t, []history.Op{{Actor: "anonymous", Message: "undo a change to index.md", Paths: []string{"index.md"}}},
			fake.ops)
	})

	t.Run("takes the change from the path the note had then and writes the path of the URL", func(t *testing.T) {
		// arrange
		renamed := history.Entry{Rev: oid("c3"), Before: oid("b1"), Blob: oid("b2"), Path: "old.md", Kind: history.KindModified}
		fake := newFake()
		fake.entries = []history.Entry{renamed}
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: renamed.Rev, From: renamed.Path})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, []undoCall{{rev: renamed.Rev, path: renamed.Path, current: []byte(current["content"].(string))}},
			fake.undos)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, undone, onDisk)
	})

	t.Run("refuses a merged text larger than a save would take", func(t *testing.T) {
		// arrange
		fake := newFake()
		fake.undone = bytes.Repeat([]byte("a"), maxEditableFile+1)
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
		assert.Equal(t, "file is too large", body["error"])
		assert.Empty(t, fake.ops)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, current["content"], string(onDisk))
	})

	t.Run("refuses a note on disk larger than a save would take, before merging", func(t *testing.T) {
		// arrange
		fake := newFake()
		ts := newTestServer(t, testOpts{history: fake})
		huge := bytes.Repeat([]byte("a"), maxEditableFile+1)
		require.NoError(t, os.WriteFile(filepath.Join(ts.root, "index.md"), huge, 0o600))

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: store.Rev(huge), Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
		assert.Equal(t, "file is too large", body["error"])
		assert.Empty(t, fake.undos)
		assert.Empty(t, fake.ops)
	})

	t.Run("answers a failure of git as history being unavailable", func(t *testing.T) {
		// arrange
		fake := newFake()
		fake.undoErr = errors.New("git merge-file: exit status 255")
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusInternalServerError, resp.status)
		assert.Equal(t, "history is unavailable", body["error"])
		assert.Empty(t, fake.ops)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
		require.NoError(t, err)
		assert.Equal(t, current["content"], string(onDisk))
	})

	t.Run("refuses a change that cannot be taken out", func(t *testing.T) {
		tests := []struct {
			name    string
			undoErr error
			want    string
		}{
			{name: "later changes touched its lines", undoErr: history.ErrUndoConflict,
				want: "later changes touched the same or nearby lines, restore a version instead"},
			{name: "it changed no text", undoErr: history.ErrNothingToUndo, want: "this version changed no text to undo"},
		}
		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				// arrange
				fake := newFake()
				fake.undoErr = fmt.Errorf("history: undo: %w", tc.undoErr)
				ts := newTestServer(t, testOpts{history: fake})
				_, current := ts.json(t, request{path: "/api/file/index.md"})

				// act
				resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: version.Rev, From: version.Path})

				// assert
				assert.Equal(t, http.StatusConflict, resp.status)
				assert.Equal(t, tc.want, body["error"])
				assert.Empty(t, fake.ops)
				onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
				require.NoError(t, err)
				assert.Equal(t, current["content"], string(onDisk))
			})
		}
	})

	t.Run("refuses a version moved out of a hidden file, before merging", func(t *testing.T) {
		// arrange
		fake := newFake()
		fake.before = map[string]history.Change{version.Rev: {Before: oid("f6"), From: ".draft.md"}}
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusConflict, resp.status)
		assert.Equal(t, "this version changed no text to undo", body["error"])
		assert.Empty(t, fake.undos)
		assert.Empty(t, fake.ops)
	})

	t.Run("refuses a version that does not belong to the path", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: newFake()})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: current["rev"].(string), Version: oid("9f"), From: version.Path})

		// assert
		assert.Equal(t, http.StatusNotFound, resp.status)
		assert.Equal(t, "no such version", body["error"])
	})

	t.Run("refuses a revision that is no longer the one on disk, before merging", func(t *testing.T) {
		// arrange
		fake := newFake()
		ts := newTestServer(t, testOpts{history: fake})
		_, current := ts.json(t, request{path: "/api/file/index.md"})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Rev: "written-by-somebody-else", Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusPreconditionFailed, resp.status)
		assert.Equal(t, "conflict", body["error"])
		assert.Equal(t, current["rev"], body["current_rev"])
		assert.Equal(t, current["content"], body["current_content"])
		assert.Empty(t, fake.undos)
	})

	t.Run("refuses a note that is not on disk", func(t *testing.T) {
		// arrange
		fake := newFake()
		fake.entries = []history.Entry{{Rev: version.Rev, Before: version.Before, Blob: version.Blob, Path: "gone.md"}}
		ts := newTestServer(t, testOpts{history: fake})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/undo/gone.md",
			body:   jsonBody(t, versionWriteRequest{Version: version.Rev}),
		})

		// assert
		assert.Equal(t, http.StatusNotFound, resp.status)
		assert.Equal(t, "not found", body["error"])
		assert.Empty(t, fake.undos)
		assert.Empty(t, fake.ops)
	})

	t.Run("is refused in read-only mode", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{readOnly: true, history: newFake()})

		// act
		resp, body := undo(t, ts, versionWriteRequest{Version: version.Rev, From: version.Path})

		// assert
		assert.Equal(t, http.StatusForbidden, resp.status)
		assert.Equal(t, "read-only mode, writing is disabled", body["error"])
	})

	t.Run("is refused for a read-only token", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{withAuth: true, history: newFake()})

		// act
		resp, body := ts.json(t, request{
			method:  http.MethodPost,
			path:    "/api/history/undo/index.md",
			body:    jsonBody(t, versionWriteRequest{Version: version.Rev, From: version.Path}),
			headers: map[string]string{"Authorization": "Bearer " + testReadToken},
		})

		// assert
		assert.Equal(t, http.StatusForbidden, resp.status)
		assert.Equal(t, "read-only token, writing is disabled", body["error"])
	})
}

func TestHistoryAnswersOnlyForFilesTheStoreShows(t *testing.T) {
	// arrange
	leaked := []byte("TOKEN=abc123\n")
	secret := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: ".env", Kind: history.KindModified}
	ts := newTestServer(t, testOpts{history: &fakeHistory{
		entries: []history.Entry{secret},
		blobs:   map[string][]byte{secret.Blob: leaked},
	}})
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, ".env"), leaked, 0o600))
	before, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
	require.NoError(t, err)

	write := func(action, p string) request {
		return request{
			method: http.MethodPost,
			path:   "/api/history/" + action + "/" + p,
			body:   jsonBody(t, versionWriteRequest{Rev: store.Rev(leaked), Version: secret.Rev, From: secret.Path}),
		}
	}
	tests := []struct {
		name string
		req  request
	}{
		{name: "the versions of a hidden file", req: request{path: "/api/history/.env"}},
		{name: "one version of a hidden file", req: request{path: "/api/history/.env?rev=" + secret.Rev}},
		{name: "a restore onto a hidden file", req: write("restore", ".env")},
		{name: "a restore out of a hidden file", req: write("restore", "index.md")},
		{name: "an undo onto a hidden file", req: write("undo", ".env")},
		{name: "an undo out of a hidden file", req: write("undo", "index.md")},
		{name: "the file of a version of a hidden file", req: request{path: "/api/history/.env?raw=after&rev=" + secret.Rev}},
		{name: "the versions of a folder", req: request{path: "/api/history/images"}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			resp, body := ts.do(t, tc.req)

			// assert
			assert.Equal(t, http.StatusNotFound, resp.status)
			assert.NotContains(t, body, "abc123")
		})
	}

	// assert
	onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
	require.NoError(t, err)
	assert.Equal(t, before, onDisk)
}

func TestAPIHistoryWithoutTheService(t *testing.T) {
	ts := newTestServer(t, testOpts{})
	_, current := ts.json(t, request{path: "/api/file/index.md"})

	tests := []struct {
		name   string
		method string
		path   string
	}{
		{name: "list", path: "/api/history/index.md"},
		{name: "one version", path: "/api/history/index.md?rev=" + oid("a1")},
		{name: "restore", method: http.MethodPost, path: "/api/history/restore/index.md"},
		{name: "undo", method: http.MethodPost, path: "/api/history/undo/index.md"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			resp, body := ts.json(t, request{
				method: tc.method,
				path:   tc.path,
				body:   jsonBody(t, versionWriteRequest{Rev: current["rev"].(string), Version: oid("a1")}),
			})

			// assert
			assert.Equal(t, http.StatusServiceUnavailable, resp.status)
			assert.Equal(t, "history is disabled", body["error"])
		})
	}
}

func TestAPIHistoryListsWhatTheRepositoryHolds(t *testing.T) {
	at := time.Date(2024, time.March, 1, 10, 30, 0, 0, time.UTC)
	entries := []history.Entry{
		{
			Rev: oid("a1"), Short: oid("a1")[:7], Blob: oid("b2"),
			Actor: "token:agent", Message: "save index.md", Path: "index.md",
			Kind: history.KindModified, At: at,
		},
		{
			Rev: oid("c3"), Short: oid("c3")[:7], Blob: oid("d4"),
			Actor: "bob", Message: "move home.md to index.md", Path: "home.md",
			Kind: history.KindRenamed, At: at.Add(-time.Hour),
		},
		{
			Rev: oid("e5"), Short: oid("e5")[:7], Blob: "",
			Actor: "external", Message: "delete home.md", Path: "home.md",
			Kind: history.KindDeleted, At: at.Add(-2 * time.Hour),
		},
	}

	t.Run("lists every version, naming the path each one had", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: &fakeHistory{entries: entries}})

		// act
		resp, body := ts.json(t, request{path: "/api/history/index.md"})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, "index.md", body["path"])
		assert.Equal(t, false, body["degraded"])

		listed, ok := body["entries"].([]any)
		require.True(t, ok)
		require.Len(t, listed, len(entries))
		for i, raw := range listed {
			got, isMap := raw.(map[string]any)
			require.True(t, isMap)
			assert.Equal(t, entries[i].Message, got["message"])
			assert.Equal(t, string(entries[i].Kind), got["kind"])
			assert.Equal(t, entries[i].Path, got["path"])
			assert.Equal(t, entries[i].Blob, got["blob"])
		}
	})

	t.Run("says the list fell behind the disk", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: &fakeHistory{degraded: true, entries: entries}})

		// act
		_, body := ts.json(t, request{path: "/api/history/index.md"})

		// assert
		assert.Equal(t, true, body["degraded"])
	})

	t.Run("takes a document that is not on disk, which is what a deletion leaves", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: &fakeHistory{entries: entries}})

		// act
		resp, body := ts.json(t, request{path: "/api/history/gone.md"})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.NotEmpty(t, body["entries"], "restoring it back is the point")
	})

	t.Run("says there is nothing yet for a document history never saw", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: &fakeHistory{}})

		// act
		resp, body := ts.json(t, request{path: "/api/history/index.md"})

		// assert
		assert.Equal(t, http.StatusOK, resp.status)
		assert.Empty(t, body["entries"])
	})

	t.Run("reports a repository that cannot be read", func(t *testing.T) {
		// arrange
		ts := newTestServer(t, testOpts{history: &fakeHistory{readErr: errors.New("git exploded")}})

		// act
		resp, _ := ts.json(t, request{path: "/api/history/index.md"})

		// assert
		assert.Equal(t, http.StatusInternalServerError, resp.status)
	})
}

func TestEveryMutationIsRecorded(t *testing.T) {
	// arrange
	fake := &fakeHistory{}
	ts := newTestServer(t, testOpts{history: fake})
	upload, contentType := multipartFile(t, "file", "shot.png", tinyPNG(t))

	// act
	calls := []request{
		{method: http.MethodPut, path: "/api/file/fresh.md", body: jsonBody(t, saveRequest{Content: "# fresh\n"})},
		{method: http.MethodPost, path: "/api/file/folder", body: jsonBody(t, createRequest{Type: "dir"})},
		{method: http.MethodPost, path: "/api/file/new.md", body: jsonBody(t, createRequest{Type: "file"})},
		{method: http.MethodDelete, path: "/api/file/new.md"},
		{method: http.MethodPost, path: "/api/move", body: jsonBody(t, moveRequest{From: "fresh.md", To: "moved.md"})},
		{method: http.MethodPost, path: "/api/upload/images", body: upload,
			headers: map[string]string{"Content-Type": contentType}},
	}
	var trashID any
	for _, call := range calls {
		resp, body := ts.json(t, call)
		require.Less(t, resp.status, http.StatusMultipleChoices, "%s %s: %v", call.method, call.path, body)
		if id, ok := body["trash_id"]; ok {
			trashID = id
		}
	}
	restored, restoredBody := ts.json(t, request{
		method: http.MethodPost, path: "/api/trash/restore", body: jsonBody(t, map[string]any{"id": trashID}),
	})

	// assert
	require.Equal(t, http.StatusOK, restored.status, restoredBody)
	assert.Equal(t, []string{
		"save fresh.md", "create folder", "create new.md", "delete new.md",
		"move fresh.md to moved.md", "upload an attachment", "restore new.md",
	}, fake.messages())
	assert.Equal(t, [][]string{
		{"fresh.md"}, nil, {"new.md"}, {"new.md"}, {"fresh.md", "moved.md"}, nil, {"new.md"},
	}, fake.given())
	assert.Equal(t, [][]string{nil, nil, nil, nil, nil, {"images/shot.png"}, {}}, fake.reported,
		"only the upload learns its path from the store, and a restored file has nothing under it")
}

func gitTracked(t *testing.T, dir string) []string {
	t.Helper()
	return strings.Fields(gitRun(t, dir, "ls-files"))
}

func gitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	base := []string{"-c", "safe.directory=" + dir, "-c", "user.name=test", "-c", "user.email=test@example.com"}
	cmd := exec.CommandContext(t.Context(), "git", append(base, args...)...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null", "LC_ALL=C")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "git %v: %s", args, out)
	return string(out)
}

func withHistory(t *testing.T, ts *testServer) *history.Service {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	notes := ts.Spaces[0].Store
	hist, err := history.New(history.Config{
		Name: testSpace, Root: notes.Dir(), Visible: notes.Visible,
		Files: func() ([]string, error) {
			files, filesErr := notes.Files()
			res := make([]string, 0, len(files))
			for _, fi := range files {
				res = append(res, fi.Path)
			}
			return res, filesErr
		},
	})
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, hist.Close()) })
	require.NoError(t, hist.Reconcile(t.Context(), "startup"))
	ts.Spaces[0].History = hist
	return hist
}

func TestADeleteAndItsUndoAreTwoCommitsAndTheTrashIsNeverTracked(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{})
	hist := withHistory(t, ts)

	// act
	deleted, deletedBody := ts.json(t, request{method: http.MethodDelete, path: "/api/file/guide.md"})
	require.Equal(t, http.StatusOK, deleted.status, deletedBody)
	duringTrash := gitTracked(t, ts.root)
	restored, restoredBody := ts.json(t, request{
		method: http.MethodPost, path: "/api/trash/restore", body: jsonBody(t, map[string]any{"id": deletedBody["trash_id"]}),
	})

	// assert
	require.Equal(t, http.StatusOK, restored.status, restoredBody)
	assert.NotContains(t, duringTrash, "guide.md")
	for _, tracked := range append(duringTrash, gitTracked(t, ts.root)...) {
		assert.NotContains(t, tracked, ".scrawl-trash")
	}
	assert.Contains(t, gitTracked(t, ts.root), "guide.md")
	entries, err := hist.Log(t.Context(), "guide.md", 0)
	require.NoError(t, err)
	messages := make([]string, 0, len(entries))
	for _, logged := range entries {
		messages = append(messages, logged.Message)
	}
	assert.Equal(t, []string{"restore guide.md", "delete guide.md", "import the existing notes"}, messages)
}

func TestMoveRecordsTheDocumentsUnderADirectory(t *testing.T) {
	// arrange
	fake := &fakeHistory{}
	ts := newTestServer(t, testOpts{history: fake})

	// act
	resp, body := ts.json(t, request{
		method: http.MethodPost, path: "/api/move",
		body: jsonBody(t, moveRequest{From: "docs", To: "manuals"}),
	})

	// assert
	require.Equal(t, http.StatusOK, resp.status, body)
	assert.Equal(t, [][]string{{"docs", "manuals"}}, fake.given(),
		"a folder is not a file, so naming it records nothing")
	assert.Equal(t, [][]string{{
		"docs/README.md", "manuals/README.md",
		"docs/page.md", "manuals/page.md",
		"docs/sub/deep.md", "manuals/sub/deep.md",
	}}, fake.reported)
}

func TestRecordNamesTheActorAndIsStrictOnlyForAToken(t *testing.T) {
	// arrange
	fake := &fakeHistory{}
	ts := newTestServer(t, testOpts{withAuth: true, history: fake})

	// act
	resp, body := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/browser.md",
		body: jsonBody(t, saveRequest{Content: "# browser\n"}), client: ts.login(t),
	})
	require.Equal(t, http.StatusOK, resp.status, body)

	resp, body = ts.json(t, request{
		method: http.MethodPut, path: "/api/file/agent.md",
		body:    jsonBody(t, saveRequest{Content: "# agent\n"}),
		headers: map[string]string{"Authorization": "Bearer " + testToken},
	})
	require.Equal(t, http.StatusOK, resp.status, body)

	// assert
	assert.Equal(t, []history.Op{
		{Actor: testUser, Message: "save browser.md", Paths: []string{"browser.md"}},
		{Actor: "token:agent", Message: "save agent.md", Paths: []string{"agent.md"}, Strict: true},
	}, fake.ops)
}

func TestAWriteHistoryCouldNotRecord(t *testing.T) {
	// arrange
	fake := &fakeHistory{failWith: errors.New("the index is locked")}
	ts := newTestServer(t, testOpts{withAuth: true, history: fake})

	// act
	agent, agentBody := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/agent.md",
		body:    jsonBody(t, saveRequest{Content: "# agent\n"}),
		headers: map[string]string{"Authorization": "Bearer " + testToken},
	})
	browser, browserBody := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/browser.md",
		body: jsonBody(t, saveRequest{Content: "# browser\n"}), client: ts.login(t),
	})

	// assert
	assert.Equal(t, http.StatusInternalServerError, agent.status)
	assert.Equal(t, "the change was written but not recorded in history", agentBody["error"])
	assert.FileExists(t, filepath.Join(ts.root, "agent.md"), "the write itself still happened")

	assert.Equal(t, http.StatusOK, browser.status)
	assert.Equal(t, true, browserBody["history_degraded"])
}

func TestADeleteHistoryCouldNotRecordStillNamesItsTrash(t *testing.T) {
	// arrange
	fake := &fakeHistory{failWith: errors.New("the index is locked")}
	ts := newTestServer(t, testOpts{withAuth: true, history: fake})
	token := map[string]string{"Authorization": "Bearer " + testToken}

	// act
	deleted, deletedBody := ts.json(t, request{method: http.MethodDelete, path: "/api/file/index.md", headers: token})
	restored, restoredBody := ts.json(t, request{
		method: http.MethodPost, path: "/api/trash/restore", headers: token,
		body: jsonBody(t, map[string]any{"id": deletedBody["trash_id"]}),
	})

	// assert
	assert.Equal(t, http.StatusInternalServerError, deleted.status)
	assert.Equal(t, "the change was written but not recorded in history", deletedBody["error"])
	assert.NotEmpty(t, deletedBody["trash_id"])
	assert.Equal(t, http.StatusInternalServerError, restored.status)
	assert.Equal(t, "the change was written but not recorded in history", restoredBody["error"])
	assert.FileExists(t, filepath.Join(ts.root, "index.md"), "the restore itself still happened")
}

func TestAWriteTheRemoteMissed(t *testing.T) {
	// arrange
	fake := &fakeHistory{pushFails: errors.New("the remote refused")}
	ts := newTestServer(t, testOpts{withAuth: true, history: fake})

	// act
	agent, agentBody := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/agent.md",
		body:    jsonBody(t, saveRequest{Content: "# agent\n"}),
		headers: map[string]string{"Authorization": "Bearer " + testToken},
	})
	browser, browserBody := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/browser.md",
		body: jsonBody(t, saveRequest{Content: "# browser\n"}), client: ts.login(t),
	})

	// assert
	assert.Equal(t, http.StatusInternalServerError, agent.status)
	assert.Equal(t, "the change was written and recorded, but not pushed to the remote", agentBody["error"])
	assert.FileExists(t, filepath.Join(ts.root, "agent.md"), "the write itself still happened")

	assert.Equal(t, http.StatusOK, browser.status, "a browser save stands and the banner says so")
	assert.Equal(t, true, browserBody["unpublished"])
	assert.Equal(t, false, browserBody["history_degraded"],
		"the commit landed, so the commit state is healthy")
}

func TestEveryMutationCarriesTheState(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{history: &fakeHistory{unpublished: true, degraded: true}})
	trashID, err := ts.Spaces[0].Store.Trash("index.md", false)
	require.NoError(t, err)

	tests := []struct {
		name    string
		request request
		status  int
	}{
		{
			name: "save", status: http.StatusOK,
			request: request{
				method: http.MethodPut, path: "/api/file/guide.md",
				body: jsonBody(t, saveRequest{Content: "# guide\n", Rev: revOf(t, ts, "guide.md")}),
			},
		},
		{
			name: "create", status: http.StatusCreated,
			request: request{
				method: http.MethodPost, path: "/api/file/fresh.md",
				body: jsonBody(t, createRequest{Type: "file"}),
			},
		},
		{
			name: "rename", status: http.StatusOK,
			request: request{
				method: http.MethodPost, path: "/api/move",
				body: jsonBody(t, moveRequest{From: "docs/page.md", To: "docs/moved.md"}),
			},
		},
		{
			name:    "delete",
			request: request{method: http.MethodDelete, path: "/api/file/docs/moved.md"},
			status:  http.StatusOK,
		},
		{
			name: "restore", status: http.StatusOK,
			request: request{
				method: http.MethodPost, path: "/api/trash/restore",
				body: jsonBody(t, trashRestoreRequest{ID: trashID}),
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			resp, body := ts.json(t, tc.request)

			// assert
			require.Equal(t, tc.status, resp.status, body)
			assert.Equal(t, true, body["unpublished"])
			assert.Equal(t, true, body["history_degraded"])
		})
	}
}

func TestAPIMeReportsThePublicationState(t *testing.T) {
	// arrange
	fake := &fakeHistory{
		unpublished: true,
		syncErr:     "push: the remote refused",
		unsynced:    history.Unsynced{Paths: []string{"guide.md", "images/logo.png"}},
		refused:     true,
	}
	ts := newTestServer(t, testOpts{history: fake})

	// act
	resp, body := ts.json(t, request{path: "/api/me"})

	// assert
	space, ok := body["space"].(map[string]any)
	require.True(t, ok, body)
	assert.Equal(t, true, space["unpublished"])
	assert.Equal(t, "push: the remote refused", space["sync_error"])
	assert.Equal(t, true, space["push_refused"])
	assert.Equal(t, map[string]any{
		"paths": []any{"guide.md", "images/logo.png"}, "many": false,
	}, space["unsynced"])
	assert.Equal(t, "private, no-store", resp.header.Get("Cache-Control"))
	assert.Equal(t, 1, fake.syncReads,
		"one load, or an error could be paired with another attempt's paths")
}

func TestAPIMeReportsTheDegradedPathSet(t *testing.T) {
	tests := []struct {
		name     string
		history  History
		expected map[string]any
	}{
		{
			name:     "no history at all",
			expected: map[string]any{"paths": []any{}, "many": false},
		},
		{
			name:     "too many to list",
			history:  &fakeHistory{unpublished: true, unsynced: history.Unsynced{Many: true}},
			expected: map[string]any{"paths": []any{}, "many": true},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			ts := newTestServer(t, testOpts{history: tc.history})

			// act
			_, body := ts.json(t, request{path: "/api/me"})

			// assert
			space, ok := body["space"].(map[string]any)
			require.True(t, ok, body)
			assert.Equal(t, tc.expected, space["unsynced"])
		})
	}
}

func TestAStoreFailureIsNeverReadAsAHistoryOne(t *testing.T) {
	// arrange
	fake := &fakeHistory{failWith: errors.New("the index is locked")}
	ts := newTestServer(t, testOpts{withAuth: true, history: fake})

	// act
	resp, body := ts.json(t, request{
		method: http.MethodPut, path: "/api/file/index.md",
		body:    jsonBody(t, saveRequest{Content: "# mine\n", Rev: "stale"}),
		headers: map[string]string{"Authorization": "Bearer " + testToken},
	})

	// assert
	assert.Equal(t, http.StatusPreconditionFailed, resp.status)
	assert.Equal(t, "conflict", body["error"])
	assert.Empty(t, fake.ops, "a mutation that failed is never recorded")
}

func TestAPIMeSaysARetryIsDue(t *testing.T) {
	// arrange
	fake := &fakeHistory{unpublished: true, syncErr: "push: the remote is down", retrying: true}
	ts := newTestServer(t, testOpts{history: fake})

	// act
	_, body := ts.json(t, request{path: "/api/me"})

	// assert
	space, ok := body["space"].(map[string]any)
	require.True(t, ok, body)
	assert.Equal(t, true, space["retrying"])
	assert.Equal(t, false, space["pushing"])
}

func TestAPIMeSaysAPushIsRunning(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{history: &fakeHistory{pushing: true}})

	// act
	_, body := ts.json(t, request{path: "/api/me"})

	// assert
	space, ok := body["space"].(map[string]any)
	require.True(t, ok, body)
	assert.Equal(t, true, space["pushing"])
}

func TestAPIHistoryVersionOfAFileThatIsNoNote(t *testing.T) {
	older, newer := []byte("print('older')\n"), []byte("print('newer')\n")
	picture := tinyPNG(t)
	tests := []struct {
		name    string
		path    string
		before  []byte
		after   []byte
		diffErr error
		want    map[string]any
	}{
		{name: "a text file carries its patch and its text, and no rendered blocks", path: "snippet.py", before: older, after: newer,
			want: map[string]any{"type": "text", "diff": "patch\n", "content": string(newer)}},
		{name: "a picture carries the sizes alone", path: "images/logo.png", before: older, after: picture,
			want: map[string]any{"type": "image", "before_size": float64(len(older)), "after_size": float64(len(picture)), "max_size": float64(history.MaxBlobBytes)}},
		{name: "a file with a name of no text carries the sizes alone", path: "data.bin", before: older, after: []byte{0, 1, 2},
			want: map[string]any{"type": "other", "before_size": float64(len(older)), "after_size": float64(3), "max_size": float64(history.MaxBlobBytes)}},
		{name: "bytes that are no text under a text name are another file", path: "data.txt", before: older, after: []byte{0, 1, 2},
			want: map[string]any{"type": "other", "before_size": float64(len(older)), "after_size": float64(3), "max_size": float64(history.MaxBlobBytes)}},
		{name: "a text that was bytes of no text before is another file", path: "data.txt", before: []byte{0, 1, 2}, after: newer,
			want: map[string]any{"type": "other", "before_size": float64(3), "after_size": float64(len(newer)), "max_size": float64(history.MaxBlobBytes)}},
		{name: "a text file whose patch is over the cap carries the sizes alone", path: "data.csv", before: older, after: newer, diffErr: fmt.Errorf("history: diff: %w", history.ErrOutputCap),
			want: map[string]any{"type": "other", "before_size": float64(len(older)), "after_size": float64(len(newer)), "max_size": float64(history.MaxBlobBytes)}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: tc.path, Kind: history.KindModified}
			ts := newTestServer(t, testOpts{history: &fakeHistory{
				entries: []history.Entry{version},
				blobs:   map[string][]byte{version.Blob: tc.after, oid("b1"): tc.before},
				before:  map[string]history.Change{version.Rev: {Before: oid("b1"), From: tc.path}},
				diff:    "patch\n",
				diffErr: tc.diffErr,
			}})

			// act
			resp, body := ts.json(t, request{path: "/api/history/" + tc.path + "?rev=" + version.Rev})

			// assert
			require.Equal(t, http.StatusOK, resp.status, body)
			want := map[string]any{"path": tc.path, "rev": version.Rev}
			maps.Copy(want, tc.want)
			assert.Equal(t, want, body)
		})
	}
}

func TestAPIHistoryOfAFileLargerThanABlobIsRead(t *testing.T) {
	huge := history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindModified}
	newServer := func(t *testing.T, maxUpload int64) *testServer {
		t.Helper()
		ts := newTestServer(t, testOpts{history: &fakeHistory{
			entries: []history.Entry{huge},
			before:  map[string]history.Change{huge.Rev: {Before: huge.Before, From: huge.Path}},
			sizes:   map[string]int64{huge.Before: 10, huge.Blob: history.MaxBlobBytes + 1},
		}})
		ts.MaxUpload = maxUpload
		return ts
	}

	t.Run("reports the sizes without reading the files", func(t *testing.T) {
		// arrange
		ts := newServer(t, 0)

		// act
		resp, body := ts.json(t, request{path: "/api/history/images/logo.png?rev=" + huge.Rev})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, map[string]any{
			"path": huge.Path, "rev": huge.Rev, "type": "image",
			"before_size": float64(10), "after_size": float64(history.MaxBlobBytes + 1), "max_size": float64(history.MaxBlobBytes),
		}, body)
	})

	t.Run("refuses to read a text file of that size", func(t *testing.T) {
		// arrange
		text := history.Entry{Rev: oid("c3"), Before: oid("d1"), Blob: oid("d2"), Path: "notes.txt", Kind: history.KindModified}
		ts := newTestServer(t, testOpts{history: &fakeHistory{
			entries: []history.Entry{text},
			blobs:   map[string][]byte{text.Before: []byte("short\n")},
			before:  map[string]history.Change{text.Rev: {Before: text.Before, From: text.Path}},
			sizes:   map[string]int64{text.Blob: history.MaxBlobBytes + 1},
		}})

		// act
		resp, body := ts.json(t, request{path: "/api/history/" + text.Path + "?rev=" + text.Rev})

		// assert
		assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
		assert.Equal(t, "file is too large", body["error"])
	})

	t.Run("refuses to serve the file", func(t *testing.T) {
		// arrange
		ts := newServer(t, 0)

		// act
		resp, body := ts.json(t, request{path: "/api/history/images/logo.png?rev=" + huge.Rev + "&raw=after"})

		// assert
		assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
		assert.Equal(t, "file is too large", body["error"])
	})

	for _, maxUpload := range []int64{0, history.MaxBlobBytes + 2} {
		t.Run(fmt.Sprintf("refuses to restore it with an upload cap of %d", maxUpload), func(t *testing.T) {
			// arrange
			ts := newServer(t, maxUpload)
			before, err := os.ReadFile(filepath.Join(ts.root, "images", "logo.png"))
			require.NoError(t, err)

			// act
			resp, body := ts.json(t, request{
				method: http.MethodPost,
				path:   "/api/history/restore/images/logo.png",
				body:   jsonBody(t, versionWriteRequest{Rev: store.Rev(before), Version: huge.Rev, From: huge.Path}),
			})

			// assert
			assert.Equal(t, http.StatusRequestEntityTooLarge, resp.status)
			assert.Equal(t, "file is too large", body["error"])
			onDisk, err := os.ReadFile(filepath.Join(ts.root, "images", "logo.png"))
			require.NoError(t, err)
			assert.Equal(t, before, onDisk)
		})
	}
}

func TestAPIHistoryListOfAFile(t *testing.T) {
	picture := tinyPNG(t)
	tests := []struct {
		name     string
		path     string
		onDisk   []byte
		text     bool
		blob     string
		wantRev  bool
		wantBack bool
	}{
		{name: "a picture is no text and carries the revision of its bytes", path: "images/logo.png", onDisk: picture,
			blob: oid("b2"), wantRev: true, wantBack: true},
		{name: "a picture as it is now cannot be restored onto itself", path: "images/logo.png", onDisk: picture,
			blob: gitBlobID(picture, 40), wantRev: true},
		{name: "an empty file carries the revision of no bytes", path: "empty.txt", onDisk: []byte{}, text: true,
			blob: gitBlobID([]byte{}, 40), wantRev: true},
		{name: "a deleted file carries no revision", path: "gone.png", blob: oid("b2"), wantBack: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			entry := history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: tc.blob, From: tc.path, Path: tc.path, Kind: history.KindModified}
			ts := newTestServer(t, testOpts{history: &fakeHistory{entries: []history.Entry{entry}}})
			if tc.onDisk != nil {
				require.NoError(t, os.WriteFile(filepath.Join(ts.root, filepath.FromSlash(tc.path)), tc.onDisk, 0o600))
			}
			rev := ""
			if tc.wantRev {
				rev = store.Rev(tc.onDisk)
			}

			// act
			resp, body := ts.json(t, request{path: "/api/history/" + tc.path})

			// assert
			require.Equal(t, http.StatusOK, resp.status, body)
			assert.Equal(t, map[string]any{
				"path":     tc.path,
				"rev":      rev,
				"text":     tc.text,
				"degraded": false,
				"entries": []any{map[string]any{
					"rev":        entry.Rev,
					"short":      entry.Short,
					"blob":       entry.Blob,
					"actor":      entry.Actor,
					"message":    entry.Message,
					"path":       entry.Path,
					"kind":       string(entry.Kind),
					"at":         entry.At.Format(time.RFC3339),
					"restorable": tc.wantBack,
					"undoable":   tc.text,
				}},
			}, body)
		})
	}
}

func TestAPIHistoryListOfAFileWithNoVersions(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{history: &fakeHistory{}})
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "ignored.bin"), []byte{0, 1, 2}, 0o600))

	// act
	resp, body := ts.json(t, request{path: "/api/history/ignored.bin"})

	// assert
	require.Equal(t, http.StatusOK, resp.status, body)
	assert.Equal(t, map[string]any{
		"path":     "ignored.bin",
		"rev":      "",
		"text":     false,
		"degraded": false,
		"entries":  []any{},
	}, body)
}

func TestAPIHistoryListOfAFileRenamedOutOfAHiddenOne(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{})
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, ".draft.txt"), []byte("plan\n"), 0o600))
	gitRun(t, ts.root, "init", "--quiet", ".")
	gitRun(t, ts.root, "add", "-A")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "secret draft")
	gitRun(t, ts.root, "mv", ".draft.txt", "plan.txt")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "publish the plan")
	moved := strings.TrimSpace(gitRun(t, ts.root, "rev-parse", "HEAD"))
	withHistory(t, ts)

	// act
	resp, body := ts.json(t, request{path: "/api/history/plan.txt"})

	// assert
	require.Equal(t, http.StatusOK, resp.status, body)
	listed, ok := body["entries"].([]any)
	require.True(t, ok)
	rows := make([]map[string]any, 0, len(listed))
	for _, raw := range listed {
		row, isMap := raw.(map[string]any)
		require.True(t, isMap)
		rows = append(rows, map[string]any{"rev": row["rev"], "path": row["path"], "message": row["message"]})
	}
	assert.Equal(t, []map[string]any{{"rev": moved, "path": "plan.txt", "message": "publish the plan"}}, rows)
}

func TestAPIHistoryRaw(t *testing.T) {
	picture, older := tinyPNG(t), []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"/>")
	moved := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindRenamed}
	first := history.Entry{Rev: oid("c3"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindAdded}
	unhidden := history.Entry{Rev: oid("d4"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindRenamed}
	deletion := history.Entry{Rev: oid("e5"), Path: "images/logo.png", Kind: history.KindDeleted}
	ts := newTestServer(t, testOpts{history: &fakeHistory{
		entries: []history.Entry{moved, first, unhidden, deletion},
		blobs:   map[string][]byte{moved.Blob: picture, oid("b1"): older, oid("f6"): []byte("TOKEN=abc123\n")},
		before: map[string]history.Change{
			moved.Rev:    {Before: oid("b1"), From: "images/old.svg"},
			unhidden.Rev: {Before: oid("f6"), From: "images/.secret.png"},
			deletion.Rev: {Before: moved.Blob, From: moved.Path},
		},
	}})
	raw := func(rev, side string) request {
		return request{path: "/api/history/images/logo.png?rev=" + rev + "&raw=" + side}
	}

	t.Run("serves the file of the version with its type and the policy of raw", func(t *testing.T) {
		// act
		resp, body := ts.do(t, raw(moved.Rev, "after"))

		// assert
		require.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, string(picture), body)
		assert.Equal(t, "image/png", resp.header.Get("Content-Type"))
		assert.Equal(t, rawContentSecurityPolicy, resp.header.Get("Content-Security-Policy"))
		assert.Equal(t, "private, max-age="+strconv.Itoa(int(rawCacheTTL.Seconds())), resp.header.Get("Cache-Control"))
		assert.Empty(t, resp.header.Get("Content-Disposition"))
	})

	t.Run("serves the file before the change under the name it had then", func(t *testing.T) {
		// act
		resp, body := ts.do(t, raw(moved.Rev, "before"))

		// assert
		require.Equal(t, http.StatusOK, resp.status)
		assert.Equal(t, string(older), body)
		assert.Equal(t, "image/svg+xml", resp.header.Get("Content-Type"))
		assert.Equal(t, `attachment; filename=old.svg`, resp.header.Get("Content-Disposition"))
	})

	tests := []struct {
		name string
		req  request
	}{
		{name: "finds nothing before the first version", req: raw(first.Rev, "before")},
		{name: "finds nothing before a version moved out of a hidden file", req: raw(unhidden.Rev, "before")},
		{name: "finds nothing after a deletion", req: raw(deletion.Rev, "after")},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			resp, body := ts.do(t, tc.req)

			// assert
			assert.Equal(t, http.StatusNotFound, resp.status)
			assert.NotContains(t, body, "abc123")
		})
	}

	t.Run("refuses a side that is neither before nor after", func(t *testing.T) {
		// act
		resp, _ := ts.do(t, raw(moved.Rev, "middle"))

		// assert
		assert.Equal(t, http.StatusBadRequest, resp.status)
	})
}

func TestAPIHistoryRestoreOfAPicture(t *testing.T) {
	const uploadCap = 2 * maxEditableFile
	fits := bytes.Repeat([]byte{0xff}, maxEditableFile+1)
	tests := []struct {
		name      string
		version   []byte
		maxUpload int64
		status    int
		written   bool
	}{
		{name: "writes the bytes of the version back, over the size of a text",
			version: fits, maxUpload: uploadCap, status: http.StatusOK, written: true},
		{name: "refuses a version over the upload cap",
			version: bytes.Repeat([]byte{0xfe}, uploadCap+1), maxUpload: uploadCap, status: http.StatusRequestEntityTooLarge},
		{name: "writes the version back with no upload cap",
			version: fits, status: http.StatusOK, written: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindModified}
			ts := newTestServer(t, testOpts{history: &fakeHistory{
				entries: []history.Entry{version},
				blobs:   map[string][]byte{version.Blob: tc.version},
			}})
			ts.MaxUpload = tc.maxUpload
			before, err := os.ReadFile(filepath.Join(ts.root, "images", "logo.png"))
			require.NoError(t, err)
			want := before
			if tc.written {
				want = tc.version
			}
			_, listed := ts.json(t, request{path: "/api/history/images/logo.png"})

			// act
			resp, body := ts.json(t, request{
				method: http.MethodPost,
				path:   "/api/history/restore/images/logo.png",
				body:   jsonBody(t, versionWriteRequest{Rev: listed["rev"].(string), Version: version.Rev, From: version.Path}),
			})

			// assert
			require.Equal(t, tc.status, resp.status, body)
			onDisk, err := os.ReadFile(filepath.Join(ts.root, "images", "logo.png"))
			require.NoError(t, err)
			assert.Equal(t, want, onDisk)
		})
	}
}

func TestAPIHistoryRestoreOfAPictureChangedSince(t *testing.T) {
	// arrange
	version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: "images/logo.png", Kind: history.KindModified}
	ts := newTestServer(t, testOpts{history: &fakeHistory{
		entries: []history.Entry{version},
		blobs:   map[string][]byte{version.Blob: {0xff}},
	}})
	onDisk, err := os.ReadFile(filepath.Join(ts.root, "images", "logo.png"))
	require.NoError(t, err)

	// act
	resp, body := ts.json(t, request{
		method: http.MethodPost,
		path:   "/api/history/restore/images/logo.png",
		body:   jsonBody(t, versionWriteRequest{Rev: "written-by-somebody-else", Version: version.Rev, From: version.Path}),
	})

	// assert
	assert.Equal(t, http.StatusPreconditionFailed, resp.status)
	assert.Equal(t, map[string]any{"error": "conflict", "current_rev": store.Rev(onDisk), "current_content": ""}, body)
}

func TestAPIHistoryRestoreOfBytesThatAreNoTextUnderATextName(t *testing.T) {
	tests := []struct {
		name    string
		path    string
		version []byte
	}{
		{name: "takes the upload cap over the size of a text", path: "data.txt",
			version: append(bytes.Repeat([]byte{0xff}, maxEditableFile), 0)},
		{name: "writes the bytes as they are, not formatted", path: "index.md",
			version: []byte("* one\n\xff\x00* two\n")},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			version := history.Entry{Rev: oid("a1"), Blob: oid("b2"), Path: tc.path, Kind: history.KindModified}
			ts := newTestServer(t, testOpts{formatOnSave: true, history: &fakeHistory{
				entries: []history.Entry{version},
				blobs:   map[string][]byte{version.Blob: tc.version},
			}})
			ts.MaxUpload = 2 * maxEditableFile
			require.NoError(t, os.WriteFile(filepath.Join(ts.root, tc.path), []byte("now\n"), 0o600))

			// act
			resp, body := ts.json(t, request{
				method: http.MethodPost,
				path:   "/api/history/restore/" + tc.path,
				body:   jsonBody(t, versionWriteRequest{Rev: store.Rev([]byte("now\n")), Version: version.Rev, From: version.Path}),
			})

			// assert
			require.Equal(t, http.StatusOK, resp.status, body)
			assert.Equal(t, store.Rev(tc.version), body["rev"])
			onDisk, err := os.ReadFile(filepath.Join(ts.root, tc.path))
			require.NoError(t, err)
			assert.Equal(t, tc.version, onDisk)
		})
	}
}

func TestAPIHistoryOfAFileWhosePathIsAFolderNow(t *testing.T) {
	ts := newTestServer(t, testOpts{})
	first := "first\n"
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "todo.txt"), []byte(first), 0o600))
	gitRun(t, ts.root, "init", "--quiet", ".")
	gitRun(t, ts.root, "add", "-A")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "by hand")
	added := strings.TrimSpace(gitRun(t, ts.root, "rev-parse", "HEAD"))
	gitRun(t, ts.root, "mv", "todo.txt", "done.txt")
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "done.txt"), []byte("second\n"), 0o600))
	require.NoError(t, os.MkdirAll(filepath.Join(ts.root, "todo.txt"), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "todo.txt", "inner.md"), []byte("# Inner\n"), 0o600))
	gitRun(t, ts.root, "add", "-A")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "rename and a folder")
	withHistory(t, ts)

	t.Run("opens the version from before the rename", func(t *testing.T) {
		// act
		resp, body := ts.json(t, request{path: "/api/history/todo.txt?rev=" + added})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, first, body["content"])
	})

	t.Run("serves the file of the version from before the rename", func(t *testing.T) {
		// act
		resp, body := ts.do(t, request{path: "/api/history/todo.txt?raw=after&rev=" + added})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, first, body)
	})

	t.Run("lists no version of the folder", func(t *testing.T) {
		// act
		resp, _ := ts.do(t, request{path: "/api/history/todo.txt"})

		// assert
		assert.Equal(t, http.StatusNotFound, resp.status)
	})

	t.Run("restores the version from before the rename", func(t *testing.T) {
		// arrange
		_, current := ts.json(t, request{path: "/api/file/done.txt"})

		// act
		resp, body := ts.json(t, request{
			method: http.MethodPost,
			path:   "/api/history/restore/done.txt",
			body:   jsonBody(t, versionWriteRequest{Rev: current["rev"].(string), Version: added, From: "todo.txt"}),
		})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		onDisk, err := os.ReadFile(filepath.Join(ts.root, "done.txt"))
		require.NoError(t, err)
		assert.Equal(t, first, string(onDisk))
	})
}

func TestAPIHistoryUndoOfAFileThatIsNoNote(t *testing.T) {
	undone := []byte("print('undone')\n")
	text := []byte("print('text')\n")
	tests := []struct {
		name    string
		path    string
		onDisk  []byte
		change  history.Change
		blob    []byte
		status  int
		message string
	}{
		{name: "merges the text of a text file", path: "snippet.py", blob: text, status: http.StatusOK},
		{name: "refuses a picture, which has no text to merge", path: "images/logo.png", blob: text,
			status: http.StatusConflict, message: "this version changed no text to undo"},
		{name: "refuses a text file renamed from a picture", path: "snippet.py", blob: text,
			change: history.Change{Before: oid("b1"), From: "images/logo.png"},
			status: http.StatusConflict, message: "this version changed no text to undo"},
		{name: "refuses a text file that holds no text on disk", path: "snippet.py", onDisk: []byte{0, 1, 2}, blob: text,
			status: http.StatusConflict, message: "this version changed no text to undo"},
		{name: "refuses a version of a text file that held no text", path: "snippet.py", blob: []byte{0, 1, 2},
			status: http.StatusConflict, message: "this version changed no text to undo"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// arrange
			version := history.Entry{Rev: oid("a1"), Before: oid("b1"), Blob: oid("b2"), Path: tc.path, Kind: history.KindModified}
			fake := &fakeHistory{entries: []history.Entry{version}, undone: undone, blobs: map[string][]byte{version.Blob: tc.blob}}
			if tc.change.From != "" {
				fake.before = map[string]history.Change{version.Rev: tc.change}
			}
			ts := newTestServer(t, testOpts{history: fake})
			full := filepath.Join(ts.root, filepath.FromSlash(tc.path))
			if tc.onDisk != nil {
				require.NoError(t, os.WriteFile(full, tc.onDisk, 0o600))
			}
			before, err := os.ReadFile(full)
			require.NoError(t, err)
			want, wantUndos := before, []undoCall(nil)
			if tc.status == http.StatusOK {
				want, wantUndos = undone, []undoCall{{rev: version.Rev, path: version.Path, current: before}}
			}

			// act
			resp, body := ts.json(t, request{
				method: http.MethodPost,
				path:   "/api/history/undo/" + tc.path,
				body:   jsonBody(t, versionWriteRequest{Rev: store.Rev(before), Version: version.Rev, From: version.Path}),
			})

			// assert
			require.Equal(t, tc.status, resp.status, body)
			if tc.message != "" {
				assert.Equal(t, tc.message, body["error"])
			}
			assert.Equal(t, wantUndos, fake.undos)
			onDisk, err := os.ReadFile(full)
			require.NoError(t, err)
			assert.Equal(t, want, onDisk)
		})
	}
}

func TestAPIHistoryOfADeletedFolderHoldingAHiddenFile(t *testing.T) {
	// arrange
	ts := newTestServer(t, testOpts{})
	secret := []byte("TOKEN=abc123\n")
	require.NoError(t, os.MkdirAll(filepath.Join(ts.root, "vault"), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "vault", ".env"), secret, 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(ts.root, "vault", "plan.md"), []byte("# Plan\n"), 0o600))
	gitRun(t, ts.root, "init", "--quiet", ".")
	gitRun(t, ts.root, "add", "-A")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "by hand")
	added := strings.TrimSpace(gitRun(t, ts.root, "rev-parse", "HEAD"))
	gitRun(t, ts.root, "rm", "-r", "--quiet", "vault")
	gitRun(t, ts.root, "commit", "--quiet", "-m", "remove the vault")
	removed := strings.TrimSpace(gitRun(t, ts.root, "rev-parse", "HEAD"))
	withHistory(t, ts)
	_, current := ts.json(t, request{path: "/api/file/index.md"})
	restore := func(target, from, rev string) request {
		return request{
			method: http.MethodPost,
			path:   "/api/history/restore/" + target,
			body:   jsonBody(t, versionWriteRequest{Rev: current["rev"].(string), Version: rev, From: from}),
		}
	}

	t.Run("lists no version", func(t *testing.T) {
		// act
		resp, body := ts.json(t, request{path: "/api/history/vault"})

		// assert
		require.Equal(t, http.StatusOK, resp.status, body)
		assert.Equal(t, []any{}, body["entries"])
	})

	tests := []struct {
		name string
		req  request
	}{
		{name: "one version", req: request{path: "/api/history/vault?rev=" + removed}},
		{name: "the file of a version", req: request{path: "/api/history/vault?raw=after&rev=" + added}},
		{name: "the file before a version", req: request{path: "/api/history/vault?raw=before&rev=" + removed}},
		{name: "a restore of the folder", req: restore("vault", "vault", added)},
		{name: "a restore out of the folder", req: restore("index.md", "vault", added)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// act
			resp, body := ts.do(t, tc.req)

			// assert
			assert.Equal(t, http.StatusNotFound, resp.status)
			assert.NotContains(t, body, "abc123")
			assert.NoDirExists(t, filepath.Join(ts.root, "vault"))
			onDisk, err := os.ReadFile(filepath.Join(ts.root, "index.md"))
			require.NoError(t, err)
			assert.Equal(t, current["content"], string(onDisk))
		})
	}
}
