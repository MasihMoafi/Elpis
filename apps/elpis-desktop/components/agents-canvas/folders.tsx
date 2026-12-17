import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { api } from "@/lib/api";
import { WHOLE_PROJECT } from "@/lib/canvas";
import { errorText } from "@/lib/error-text.mts";

/** The folders an agent may write, chosen from the project's own (GET /api/folders) or the whole project, besides the
 * agent's own folder (`ownFolders`), which the run makes and which `own` shows. */
/** The project's folders (GET /api/folders), which agents may write: read once per project, shared by the pickers
 * and by Elpis when it fills in the team. */
export function useProjectFolders(cwd?: string) {
  const [listing, setListing] = useState<{ cwd: string; folders: string[] | null; error: string }>();
  useEffect(() => {
    if (!cwd) return;
    const request = new AbortController();
    api<{ data: string[] }>(`/folders?cwd=${encodeURIComponent(cwd)}`, undefined, request.signal)
      .then(result => {
        if (!request.signal.aborted) setListing({ cwd, folders: result.data, error: "" });
      })
      .catch(cause => {
        if (!request.signal.aborted) setListing({ cwd, folders: null, error: errorText(cause) });
      });
    return () => request.abort();
  }, [cwd]);
  return listing && listing.cwd === cwd
    ? { folders: listing.folders, error: listing.error }
    : { folders: null, error: "" };
}

export const folderLabel = (folder: string) => (folder === WHOLE_PROJECT ? "Whole project" : folder);

export function FolderPicker({
  cwd,
  folders,
  error,
  value,
  own,
  reportOnly,
  onChange,
}: {
  cwd?: string | undefined;
  folders: string[] | null;
  error: string;
  value: string[];
  own?: string | undefined;
  reportOnly?: boolean;
  onChange: (folders: string[]) => void;
}) {
  const left = (folders ? [WHOLE_PROJECT, ...folders] : []).filter(folder => !value.includes(folder));
  return (
    <div className="canvas-folders" role="group" aria-label="May write">
      <span title={cwd}>May write{cwd ? ` in ${cwd.split("/").filter(Boolean).at(-1) || cwd}` : ""}</span>
      <span className="canvas-folders-chosen">
        {own && (
          <span
            className="canvas-chip"
            title={`${own}: its own folder. The run makes it, and the agent and its check write their reports there.`}
          >
            <span className="canvas-chip-label">{own}</span>
          </span>
        )}
        {value.map(folder => (
          <span key={folder} className="canvas-chip" title={folderLabel(folder)}>
            <span className="canvas-chip-label">{folderLabel(folder)}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${folderLabel(folder)}`}
              onClick={() => onChange(value.filter(item => item !== folder))}
            >
              <X className="size-3" />
            </Button>
          </span>
        ))}
      </span>
      {!cwd ? (
        <small>Agents write inside a project: choose one at the top.</small>
      ) : error ? (
        <small role="alert">{error}</small>
      ) : (
        <OptionSelect
          aria-label="Add a folder"
          value=""
          onChange={event => {
            if (event.target.value) onChange([...value, event.target.value]);
          }}
        >
          <option value="" disabled>
            {folders === null
              ? "Loading the project's folders…"
              : !value.length && reportOnly
                ? (own ? "Report folder only" : "Read only · evidence in chat")
                : !value.length && folders.length
                  ? "Auto or choose a project folder…"
                  : left.length
                    ? "Add a folder it may write…"
                    : "No more folders"}
          </option>
          {left.map(folder => (
            <option key={folder} value={folder}>
              {folderLabel(folder)}
            </option>
          ))}
        </OptionSelect>
      )}
    </div>
  );
}
