package server

import (
	"bytes"
	"context"
	"crypto/sha1" //nolint:gosec // git names a blob by its sha-1, this is no security check
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"log"
	"math"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aleksey925/scrawl/internal/auth"
	"github.com/aleksey925/scrawl/internal/history"
	"github.com/aleksey925/scrawl/internal/htmldiff"
	"github.com/aleksey925/scrawl/internal/render"
	"github.com/aleksey925/scrawl/internal/store"
)

const historyLimit = 200

type History interface {
	Enabled() bool
	Degraded() bool
	Unpublished() bool
	SyncState() history.SyncState
	Remote() bool
	CheckDivergence(ctx context.Context) (history.Divergence, error)
	ResetToRemote(ctx context.Context, op history.ResetOp) (history.ResetResult, error)
	Record(ctx context.Context, op history.Op, mutate func() ([]string, error)) error
	Log(ctx context.Context, p string, limit int) ([]history.Entry, error)
	Version(ctx context.Context, rev, p string) (string, error)
	Change(ctx context.Context, rev, p string) (history.Change, error)
	Show(ctx context.Context, blob string) ([]byte, error)
	Diff(ctx context.Context, rev, p string) (string, error)
	Undo(ctx context.Context, rev, p string, current []byte) ([]byte, error)
}

var errHistoryNotRecorded = errors.New("not recorded in history")

type historyEntry struct {
	Rev        string    `json:"rev"`
	Short      string    `json:"short"`
	Blob       string    `json:"blob"`
	Actor      string    `json:"actor"`
	Message    string    `json:"message"`
	Path       string    `json:"path"`
	Kind       string    `json:"kind"`
	At         time.Time `json:"at"`
	Restorable bool      `json:"restorable"`
	Undoable   bool      `json:"undoable"`
}

type versionWriteRequest struct {
	Rev     string `json:"rev"`
	Version string `json:"version"`
	From    string `json:"from"`
}

func (m *mount) history() History {
	if m.spc.History == nil {
		return (*history.Service)(nil)
	}
	return m.spc.History
}

const (
	versionMarkdown = "markdown"
	versionText     = "text"
	versionImage    = "image"
	versionOther    = "other"
)

func (m *mount) versioned(p string) bool {
	if !m.spc.Store.Visible(p) {
		return false
	}
	fi, err := m.spc.Store.Stat(p)
	return err != nil || !fi.IsDir
}

func (m *mount) undoablePath(p string) bool {
	return isTextFile(p) && m.spc.Store.Visible(p)
}

func versionType(p string, sides ...[]byte) string {
	contentType, _ := rawContentType(p)
	switch {
	case isMarkdown(p):
		return versionMarkdown
	case strings.HasPrefix(contentType, "image/"):
		return versionImage
	case !isTextFile(p):
		return versionOther
	}
	for _, side := range sides {
		if side != nil && !textContent(side) {
			return versionOther
		}
	}
	return versionText
}

func (m *mount) restoreLimit(p string) int64 {
	switch {
	case isTextFile(p):
		return maxEditableFile
	case m.MaxUpload <= 0:
		return math.MaxInt64
	}
	return m.MaxUpload
}

func (m *mount) historyPath(w http.ResponseWriter, r *http.Request) (string, bool) {
	p, ok := contentPath(r, "path")
	if !ok || p == "" {
		jsonError(w, http.StatusBadRequest, "bad path")
		return "", false
	}
	if !m.versioned(p) {
		failJSON(w, r, fmt.Errorf("history %q: %w", p, store.ErrNotFound))
		return "", false
	}
	return p, true
}

func (m *mount) apiHistory(w http.ResponseWriter, r *http.Request) {
	p, ok := m.historyPath(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	if rev := query.Get("rev"); rev != "" {
		if side := query.Get("raw"); side != "" {
			m.historyRaw(w, r, p, rev, side)
			return
		}
		m.historyVersion(w, r, p, rev)
		return
	}

	entries, err := m.history().Log(r.Context(), p, historyLimit)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	current, _, readErr := m.spc.Store.Read(p)
	rev := ""
	switch {
	case readErr != nil:
		current = nil
	case current == nil:
		current = []byte{}
	}
	if current != nil {
		rev = store.Rev(current)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":     p,
		"rev":      rev,
		"text":     isTextFile(p),
		"degraded": m.history().Degraded(),
		"entries":  m.historyEntries(entries, currentBlob(current, entries)),
	})
}

func (m *mount) historyRaw(w http.ResponseWriter, r *http.Request, p, rev, side string) {
	change, err := m.history().Change(r.Context(), rev, p)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	blob, name := change.After, p
	switch side {
	case "after":
	case "before":
		blob, name = change.Before, change.From
		if !m.spc.Store.Visible(name) {
			blob = ""
		}
	default:
		jsonError(w, http.StatusBadRequest, "raw is before or after")
		return
	}
	if blob == "" {
		failHistory(w, r, fmt.Errorf("history: %s of %s %q: %w", side, rev, p, history.ErrNoVersion))
		return
	}
	data, err := m.history().Show(r.Context(), blob)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	h := w.Header()
	setRawHeaders(h, path.Base(name))
	h.Set("Cache-Control", "private, max-age="+strconv.Itoa(int(rawCacheTTL.Seconds())))
	http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(data))
}

func (m *mount) historyVersion(w http.ResponseWriter, r *http.Request, p, rev string) {
	change, err := m.history().Change(r.Context(), rev, p)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	diff, err := m.history().Diff(r.Context(), rev, p)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	after, err := m.blobContent(r.Context(), change.After)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	var before []byte
	if m.spc.Store.Visible(change.From) {
		if before, err = m.blobContent(r.Context(), change.Before); err != nil {
			failHistory(w, r, err)
			return
		}
	}

	kind := versionType(p, before, after)
	res := map[string]any{"path": p, "rev": rev, "type": kind}
	if before != nil {
		res["before_size"] = len(before)
	}
	if after != nil {
		res["after_size"] = len(after)
	}
	if kind != versionMarkdown && kind != versionText {
		writeJSON(w, http.StatusOK, res)
		return
	}
	res["diff"] = diff
	if after != nil && len(after) <= maxEditableFile {
		res["content"] = string(after)
	}
	if kind == versionMarkdown {
		changes, cErr := compareDocs(change.From, before, p, after, m.renderSaved)
		if cErr != nil {
			log.Printf("[WARN] compare %s at %s: %v", p, rev, cErr)
		} else {
			res["changes"] = changes
		}
	}
	writeJSON(w, http.StatusOK, res)
}

func (m *mount) blobContent(ctx context.Context, blob string) ([]byte, error) {
	if blob == "" {
		return nil, nil
	}
	return m.history().Show(ctx, blob)
}

type sideRenderer func(docPath string, data []byte) (render.Result, error)

func compareDocs(oldPath string, old []byte, curPath string, cur []byte, renderSide sideRenderer) ([]htmldiff.Row, error) {
	oldDoc, err := diffSide(oldPath, old, renderSide)
	if err != nil {
		return nil, err
	}
	curDoc, err := diffSide(curPath, cur, renderSide)
	if err != nil {
		return nil, err
	}
	return withDeadline(curPath, renderTimeout, func() ([]htmldiff.Row, error) {
		return htmldiff.Diff(oldDoc, curDoc)
	})
}

func diffSide(p string, data []byte, renderSide sideRenderer) (htmldiff.Document, error) {
	if data == nil {
		return htmldiff.Document{}, nil
	}
	res, err := renderSide(p, data)
	if err != nil {
		return htmldiff.Document{}, err
	}
	return htmldiff.Document{Frontmatter: render.Frontmatter(data), HTML: string(res.HTML)}, nil
}

func (m *mount) renderSaved(p string, data []byte) (render.Result, error) {
	return m.renderDoc(p, data, store.Rev(data))
}

func (m *mount) versionContent(ctx context.Context, rev, p string) ([]byte, error) {
	blob, err := m.history().Version(ctx, rev, p)
	if err != nil {
		return nil, err
	}
	if blob == "" {
		return nil, fmt.Errorf("history: version %s %q: %w", rev, p, history.ErrNoVersion)
	}
	return m.history().Show(ctx, blob)
}

func (m *mount) historyRequest(w http.ResponseWriter, r *http.Request) (string, versionWriteRequest, bool) {
	if m.refuseReadOnly(w, r) {
		return "", versionWriteRequest{}, false
	}
	p, ok := m.historyPath(w, r)
	if !ok {
		return "", versionWriteRequest{}, false
	}
	var req versionWriteRequest
	if !decodeJSON(w, r, &req, maxJSONBody) {
		return "", versionWriteRequest{}, false
	}
	if req.From == "" {
		req.From = p
	}
	if !m.spc.Store.Visible(req.From) {
		failJSON(w, r, fmt.Errorf("history %q: %w", req.From, store.ErrNotFound))
		return "", versionWriteRequest{}, false
	}
	return p, req, true
}

func (m *mount) apiHistoryRestore(w http.ResponseWriter, r *http.Request) {
	p, req, ok := m.historyRequest(w, r)
	if !ok {
		return
	}
	data, err := m.versionContent(r.Context(), req.Version, req.From)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	m.writeVersion(w, r, p, req.Rev, data, "restore "+p)
}

func (m *mount) apiHistoryUndo(w http.ResponseWriter, r *http.Request) {
	p, req, ok := m.historyRequest(w, r)
	if !ok {
		return
	}
	current, _, err := m.spc.Store.Read(p)
	if err != nil {
		failJSON(w, r, err)
		return
	}
	if len(current) > maxEditableFile {
		jsonError(w, http.StatusRequestEntityTooLarge, errMessage(store.ErrTooLarge))
		return
	}
	if store.Rev(current) != req.Rev {
		writeConflict(w, http.StatusPreconditionFailed, "conflict", store.Rev(current), conflictText(current))
		return
	}
	change, err := m.history().Change(r.Context(), req.Version, req.From)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	if !m.undoablePath(p) || !m.undoablePath(change.From) || !textContent(current) {
		failHistory(w, r, fmt.Errorf("history: undo %s %q: %w", req.Version, change.From, history.ErrNothingToUndo))
		return
	}
	data, err := m.history().Undo(r.Context(), req.Version, req.From, current)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	m.writeVersion(w, r, p, req.Rev, data, "undo a change to "+p)
}

func (m *mount) writeVersion(w http.ResponseWriter, r *http.Request, p, rev string, data []byte, message string) {
	if int64(len(data)) > m.restoreLimit(p) {
		jsonError(w, http.StatusRequestEntityTooLarge, errMessage(store.ErrTooLarge))
		return
	}
	r = m.keepThrough(r, p)
	data = []byte(m.formatOnSave(r, p, string(data)).text)

	var fi store.FileInfo
	err := m.record(r, history.Op{Message: message, Paths: []string{p}}, func() ([]string, error) {
		var writeErr error
		fi, writeErr = m.spc.Store.Write(p, data, rev)
		return nil, writeErr
	})
	var conflict *store.ConflictError
	switch {
	case errors.As(err, &conflict):
		writeConflict(w, http.StatusPreconditionFailed, "conflict", conflict.CurrentRev, conflictText(conflict.Current))
		return
	case err != nil:
		failJSON(w, r, err)
		return
	}

	m.touch(p)
	writeJSON(w, http.StatusOK, m.withHistory(map[string]any{
		"path": p, "rev": store.Rev(data), "mod_time": fi.ModTime,
	}))
}

func (m *mount) record(r *http.Request, op history.Op, mutate func() ([]string, error)) error {
	op.Actor = m.actor(r)
	op.Strict = auth.ByToken(r)

	var mutated error
	err := m.history().Record(r.Context(), op, func() ([]string, error) {
		paths, mErr := mutate()
		mutated = mErr
		return paths, mErr
	})
	switch {
	case err == nil, mutated != nil:
		return err
	case errors.Is(err, history.ErrBadPath):
		return fmt.Errorf("%w: %w", store.ErrForbidden, err)
	case errors.Is(err, history.ErrNotPublished):
		return err
	}
	return fmt.Errorf("%w: %w", errHistoryNotRecorded, err)
}

func (wb *Web) actor(r *http.Request) string {
	if wb.Auth == nil {
		return ""
	}
	return wb.Auth.Actor(r)
}

func (m *mount) withHistory(res map[string]any) map[string]any {
	res["history_degraded"] = m.history().Degraded()
	res["unpublished"] = m.history().Unpublished()
	return res
}

func failHistory(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, history.ErrDisabled):
		jsonError(w, http.StatusServiceUnavailable, "history is disabled")
	case errors.Is(err, history.ErrBadPath):
		jsonError(w, http.StatusBadRequest, "bad path")
	case errors.Is(err, history.ErrNoVersion):
		jsonError(w, http.StatusNotFound, "no such version")
	case errors.Is(err, history.ErrUndoConflict):
		jsonError(w, http.StatusConflict, "later changes touched the same or nearby lines, restore a version instead")
	case errors.Is(err, history.ErrNothingToUndo):
		jsonError(w, http.StatusConflict, "this version changed no text to undo")
	default:
		log.Printf("[ERROR] %s %s: %v", r.Method, r.URL.Path, err)
		jsonError(w, http.StatusInternalServerError, "history is unavailable")
	}
}

func (m *mount) historyEntries(entries []history.Entry, current string) []historyEntry {
	res := make([]historyEntry, 0, len(entries))
	for _, ent := range entries {
		res = append(res, historyEntry{
			Rev:        ent.Rev,
			Short:      ent.Short,
			Blob:       ent.Blob,
			Actor:      ent.Actor,
			Message:    ent.Message,
			Path:       ent.Path,
			Kind:       string(ent.Kind),
			At:         ent.At,
			Restorable: ent.Blob != "" && ent.Blob != current,
			Undoable:   history.Undoable(ent.Before, ent.Blob) && m.undoablePath(ent.Path) && m.undoablePath(ent.From),
		})
	}
	return res
}

func currentBlob(current []byte, entries []history.Entry) string {
	idx := slices.IndexFunc(entries, func(ent history.Entry) bool { return ent.Blob != "" })
	if idx < 0 || current == nil {
		return ""
	}
	return blobID(current, len(entries[idx].Blob))
}

func conflictText(current []byte) []byte {
	if textContent(current) {
		return current
	}
	return nil
}

func blobID(data []byte, idLen int) string {
	var h hash.Hash
	if idLen == sha256.Size*2 {
		h = sha256.New()
	} else {
		h = sha1.New() //nolint:gosec // git names a blob by its sha-1, this is no security check
	}
	h.Write([]byte("blob " + strconv.Itoa(len(data)) + "\x00"))
	h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}
