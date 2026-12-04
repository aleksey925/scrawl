import { useState, type JSX } from 'react';
import { useNavigate, useParams } from 'react-router';

import { DocumentView } from '../components/DocumentView';
import { cameFrom } from '../historyTrail';
import { documentUrl } from '../paths';
import { HistoryDialog } from '../shell/HistoryDialog';
import { NoteExtensions } from '../shell/NoteExtensions';

export function Component(): JSX.Element {
  const params = useParams();
  const path = params['*'] ?? '';
  const navigate = useNavigate();
  const [reads, setReads] = useState(0);
  const note = documentUrl(path);

  return (
    <>
      <NoteExtensions>
        <DocumentView key={reads} path={path} />
      </NoteExtensions>
      <HistoryDialog
        path={path}
        onClose={() => void (cameFrom(note) ? navigate(-1) : navigate(note, { replace: true }))}
        onNoteChanged={() => setReads((count) => count + 1)}
      />
    </>
  );
}
