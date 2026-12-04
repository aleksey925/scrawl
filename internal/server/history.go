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
	"io"
	"log"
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
	Size(ctx context.Context, blob string) (int64, error)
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

type versionKind string

const (
	versionMarkdown versionKind = "markdown"
	versionText     versionKind = "text"
	versionImage    versionKind = "image"
	versionOther    versionKind = "other"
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

func versionType(p string) versionKind {
	contentType, _ := rawContentType(p)
	switch {
	case isMarkdown(p):
		return versionMarkdown
	case strings.HasPrefix(contentType, "image/"):
		return versionImage
	case !isTextFile(p):
		return versionOther
	}
	return versionText
}

func (m *mount) restoreLimit(p string, data []byte) int64 {
	switch {
	case isTextFile(p) && textContent(data):
		return maxEditableFile
	case m.MaxUpload > 0:
		return min(m.MaxUpload, history.MaxBlobBytes)
	}
	return history.MaxBlobBytes
}

func (m *mount) historyPath(w http.ResponseWriter, r *http.Request, allowed func(string) bool) (string, bool) {
	p, ok := contentPath(r, "path")
	if !ok || p == "" {
		jsonError(w, http.StatusBadRequest, "bad path")
		return "", false
	}
	if !allowed(p) {
		failJSON(w, r, fmt.Errorf("history %q: %w", p, store.ErrNotFound))
		return "", false
	}
	return p, true
}

func (m *mount) apiHistory(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	rev := query.Get("rev")
	allowed := m.versioned
	if rev != "" {
		allowed = m.spc.Store.Visible
	}
	p, ok := m.historyPath(w, r, allowed)
	if !ok {
		return
	}
	if rev != "" {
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
	rev, current := m.currentFile(p, entries)
	writeJSON(w, http.StatusOK, map[string]any{
		"path":     p,
		"rev":      rev,
		"text":     isTextFile(p),
		"degraded": m.history().Degraded(),
		"entries":  m.historyEntries(entries, current),
	})
}

func (m *mount) currentFile(p string, entries []history.Entry) (rev, blob string) {
	if len(entries) == 0 {
		return "", ""
	}
	f, fi, err := m.spc.Store.Open(p)
	if err != nil {
		return "", ""
	}
	defer f.Close()
	h := blobHash(fi.Size, blobIDLen(entries))
	if rev, err = store.ReadRev(io.TeeReader(f, h)); err != nil {
		return "", ""
	}
	return rev, hex.EncodeToString(h.Sum(nil))
}

func (m *mount) change(w http.ResponseWriter, r *http.Request, p, rev string) (history.Change, bool) {
	change, err := m.history().Change(r.Context(), rev, p)
	if err != nil {
		failHistory(w, r, err)
		return history.Change{}, false
	}
	if !m.spc.Store.Visible(change.From) {
		change.Before = ""
	}
	return change, true
}

func (m *mount) historyRaw(w http.ResponseWriter, r *http.Request, p, rev, side string) {
	change, ok := m.change(w, r, p, rev)
	if !ok {
		return
	}
	blob, name := change.After, p
	switch side {
	case "after":
	case "before":
		blob, name = change.Before, change.From
	default:
		jsonError(w, http.StatusBadRequest, "raw is before or after")
		return
	}
	if blob == "" {
		failHistory(w, r, fmt.Errorf("history: %s of %s %q: %w", side, rev, p, history.ErrNoVersion))
		return
	}
	data, ok := m.blobWithin(w, r, blob, history.MaxBlobBytes)
	if !ok {
		return
	}
	setRawHeaders(w.Header(), path.Base(name))
	http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(data))
}

func (m *mount) blobWithin(w http.ResponseWriter, r *http.Request, blob string, limit int64) ([]byte, bool) {
	size, err := m.history().Size(r.Context(), blob)
	if err != nil {
		failHistory(w, r, err)
		return nil, false
	}
	if size > limit {
		jsonError(w, http.StatusRequestEntityTooLarge, errMessage(store.ErrTooLarge))
		return nil, false
	}
	data, err := m.history().Show(r.Context(), blob)
	if err != nil {
		failHistory(w, r, err)
		return nil, false
	}
	return data, true
}

func (m *mount) historyVersion(w http.ResponseWriter, r *http.Request, p, rev string) {
	change, ok := m.change(w, r, p, rev)
	if !ok {
		return
	}
	kind := versionType(p)
	res := map[string]any{"path": p, "rev": rev, "type": kind}
	if kind == versionImage || kind == versionOther {
		m.fileVersion(w, r, change, res)
		return
	}
	m.textVersion(w, r, p, rev, change, res)
}

func (m *mount) textVersion(w http.ResponseWriter, r *http.Request, p, rev string, change history.Change, res map[string]any) {
	after, ok := m.versionSide(w, r, change.After)
	if !ok {
		return
	}
	before, ok := m.versionSide(w, r, change.Before)
	if !ok {
		return
	}
	if !isMarkdown(p) && (binary(before) || binary(after)) {
		res["type"] = versionOther
		m.fileVersion(w, r, change, res)
		return
	}
	diff, err := m.history().Diff(r.Context(), rev, p)
	if errors.Is(err, history.ErrOutputCap) {
		res["type"] = versionOther
		m.fileVersion(w, r, change, res)
		return
	}
	if err != nil {
		failHistory(w, r, err)
		return
	}
	res["diff"] = diff
	if after != nil && len(after) <= maxEditableFile {
		res["content"] = string(after)
	}
	if isMarkdown(p) {
		changes, cErr := compareDocs(change.From, before, p, after, m.renderSaved)
		if cErr != nil {
			log.Printf("[WARN] compare %s at %s: %v", p, rev, cErr)
		} else {
			res["changes"] = changes
		}
	}
	writeJSON(w, http.StatusOK, res)
}

func (m *mount) versionSide(w http.ResponseWriter, r *http.Request, blob string) ([]byte, bool) {
	if blob == "" {
		return nil, true
	}
	return m.blobWithin(w, r, blob, history.MaxBlobBytes)
}

func (m *mount) fileVersion(w http.ResponseWriter, r *http.Request, change history.Change, res map[string]any) {
	sizes := []struct{ key, blob string }{{"before_size", change.Before}, {"after_size", change.After}}
	for _, side := range sizes {
		if side.blob == "" {
			continue
		}
		size, err := m.history().Size(r.Context(), side.blob)
		if err != nil {
			failHistory(w, r, err)
			return
		}
		res[side.key] = size
	}
	res["max_size"] = history.MaxBlobBytes
	writeJSON(w, http.StatusOK, res)
}

func binary(data []byte) bool {
	return data != nil && !textContent(data)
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

func (m *mount) historyRequest(w http.ResponseWriter, r *http.Request) (string, versionWriteRequest, bool) {
	if m.refuseReadOnly(w, r) {
		return "", versionWriteRequest{}, false
	}
	p, ok := m.historyPath(w, r, m.versioned)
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
	blob, err := m.history().Version(r.Context(), req.Version, req.From)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	if blob == "" {
		failHistory(w, r, fmt.Errorf("history: version %s %q: %w", req.Version, req.From, history.ErrNoVersion))
		return
	}
	data, ok := m.blobWithin(w, r, blob, history.MaxBlobBytes)
	if !ok {
		return
	}
	m.writeVersion(w, r, p, req.Rev, data, "restore "+p)
}

func (m *mount) apiHistoryUndo(w http.ResponseWriter, r *http.Request) {
	p, req, ok := m.historyRequest(w, r)
	if !ok {
		return
	}
	if !m.undoablePath(p) {
		failHistory(w, r, fmt.Errorf("history: undo %s %q: %w", req.Version, p, history.ErrNothingToUndo))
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
	if !m.undoablePath(change.From) || !textContent(current) {
		failHistory(w, r, fmt.Errorf("history: undo %s %q: %w", req.Version, change.From, history.ErrNothingToUndo))
		return
	}
	if !m.textBlobs(w, r, change) {
		return
	}
	data, err := m.history().Undo(r.Context(), req.Version, req.From, current)
	if err != nil {
		failHistory(w, r, err)
		return
	}
	m.writeVersion(w, r, p, req.Rev, data, "undo a change to "+p)
}

func (m *mount) textBlobs(w http.ResponseWriter, r *http.Request, change history.Change) bool {
	for _, blob := range []string{change.Before, change.After} {
		data, err := m.blobContent(r.Context(), blob)
		if err != nil {
			failHistory(w, r, err)
			return false
		}
		if binary(data) {
			failHistory(w, r, fmt.Errorf("history: undo %q: %w", change.From, history.ErrNothingToUndo))
			return false
		}
	}
	return true
}

func (m *mount) writeVersion(w http.ResponseWriter, r *http.Request, p, rev string, data []byte, message string) {
	if int64(len(data)) > m.restoreLimit(p, data) {
		jsonError(w, http.StatusRequestEntityTooLarge, errMessage(store.ErrTooLarge))
		return
	}
	if textContent(data) {
		r = m.keepThrough(r, p)
		data = []byte(m.formatOnSave(r, p, string(data)).text)
	}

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
		if !m.spc.Store.Visible(ent.Path) {
			continue
		}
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

func blobIDLen(entries []history.Entry) int {
	idx := slices.IndexFunc(entries, func(ent history.Entry) bool { return ent.Blob != "" })
	if idx < 0 {
		return sha1.Size * 2
	}
	return len(entries[idx].Blob)
}

func conflictText(current []byte) []byte {
	if textContent(current) {
		return current
	}
	return nil
}

func blobHash(size int64, idLen int) hash.Hash {
	var h hash.Hash
	if idLen == sha256.Size*2 {
		h = sha256.New()
	} else {
		h = sha1.New() //nolint:gosec // git names a blob by its sha-1, this is no security check
	}
	h.Write([]byte("blob " + strconv.FormatInt(size, 10) + "\x00"))
	return h
}
