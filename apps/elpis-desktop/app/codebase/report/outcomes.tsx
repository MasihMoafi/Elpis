import { useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Segmented, SettingsEmpty, SettingsGroup } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger } from "@/components/ui/combobox";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Input } from "@/components/ui/input";
import { SearchField } from "@/components/ui/search-field";
import { Textarea } from "@/components/ui/textarea";
import { measures, useDraft, useObservations, type Change, type Delivery, type Result } from "./observations";
import { Heading, ReportTable, type ProjectReport } from "./reports";

type Observations = ReturnType<typeof useObservations>;
function ChangePicker({ data, state, selected }: { data: Delivery; state: Observations; selected: Change }) {
  const [query, setQuery] = useState("");
  const label = (item: Change) => item.subject + " " + item.id;
  return <Combobox items={data.changes} value={selected} inputValue={query} onInputValueChange={setQuery}
    itemToStringLabel={label} itemToStringValue={item => item.id}
    onValueChange={item => { if (item) { state.open(item.id); setQuery(""); } }}>
    <ComboboxTrigger role="combobox" aria-label="Change" className="outcome-change" onClick={() => setQuery("")}>
      <span><bdi>{selected.subject}</bdi>
        <small>{selected.date} · {selected.id.slice(0, 8)}{state.saved.has(selected.id) && " · Recorded"}</small>
      </span>
      <ChevronDown size={16} aria-hidden="true" />
    </ComboboxTrigger>
    <ComboboxContent className="outcome-list">
      <SearchField variant="bare"><ComboboxInput autoFocus aria-label="Find a change" placeholder="Search title or commit" /></SearchField>
      <ComboboxEmpty>No matching changes. Try a different title or commit.</ComboboxEmpty>
      <ComboboxList>
        {(item: Change) => <ComboboxItem key={item.id} value={item}>
          <span><bdi>{item.subject}</bdi><small>{item.date} · {item.id.slice(0, 8)}{state.saved.has(item.id) && " · Recorded"}</small></span>
        </ComboboxItem>}
      </ComboboxList>
    </ComboboxContent>
  </Combobox>;
}

function Editor({ name, saved, close }: { name: string; saved: Result | undefined; close: (notice: string) => void }) {
  const { fields, change, save, busy, dirty, notice, discard, confirm, setConfirm } = useDraft(name, saved, close);
  return <form onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset className="outcome-fields" disabled={busy}>
      <div><p>Behavior check</p>
        <Segmented label="Behavior check" value={fields.quality} options={[
          { value: "", label: "Unknown" }, { value: "passed", label: "Passed" }, { value: "failed", label: "Failed" },
        ]} onChange={quality => change({ quality })} />
      </div>
      <div><p>User target</p>
        <Segmented label="User target" value={fields.impact} options={[
          { value: "", label: "Unknown" }, { value: "met", label: "Met" }, { value: "missed", label: "Missed" },
        ]} onChange={impact => change({ impact })} />
      </div>
      <div className="col-span-full">
        <label htmlFor="evidence">Evidence</label>
        <Textarea id="evidence" rows={2} dir="auto" maxLength={800}
          placeholder="What did you expect, what happened, and where did you check?"
          value={fields.evidence} onChange={event => change({ evidence: event.target.value })} />
      </div>
      <label>Human minutes<Input type="number" min={0} max={1e9} step="any" placeholder="Unknown"
        value={fields.minutes} onChange={event => change({ minutes: event.target.value })} /></label>
      <label>Spend in dollars<Input type="number" min={0} max={1e9} step="0.01" placeholder="Unknown"
        value={fields.spend} onChange={event => change({ spend: event.target.value })} /></label>
      <p className="col-span-full text-muted-foreground">Leave unknown costs blank. Zero means no time or money spent.</p>
      {confirm ? <div className="outcome-actions">
        <p>Remove the saved outcome for this change?</p>
        <Button type="button" variant="outline" onClick={() => setConfirm(false)}>Cancel</Button>
        <Button type="button" variant="destructive" onClick={() => void save(true)}>Remove outcome</Button>
      </div> : <div className="outcome-actions">
        <Button type="submit">{busy ? "Saving…" : "Save outcome"}</Button>
        {dirty && <Button variant="ghost" type="button" onClick={discard}>Discard edits</Button>}
        {saved && <Button variant="ghost" type="button" onClick={() => setConfirm(true)}>Clear outcome</Button>}
        <span role="status">{notice || (dirty ? "Unsaved" : "")}</span>
      </div>}
    </fieldset>
  </form>;
}

const dates = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const date = (value: string) => dates.format(new Date(value));

function Comparison({ data, saved }: { data: Delivery; saved: Map<string, Result> }) {
  const current = measures(data.changes.filter(r => r.date >= data.current), saved);
  const previous = measures(data.changes.filter(r => r.date < data.current), saved);
  const until = dates.format(Date.parse(data.current) - 86400000);
  const rows = Object.entries(current).map(([label, value], i) => [label, value, Object.values(previous)[i]]);
  return <>
    <ReportTable comparison label="Outcomes by period" headers={["Measure", "Last 30 days · " + date(data.current) + " – " + date(data.through),
      "Previous 30 days · " + date(data.from) + " – " + until]} rows={saved.size ? rows : rows.slice(0, 4)} />
    {!saved.size && <p>Record a change to compare behavior checks, user targets, time and spend.</p>}
    <Disclosure>
      <DisclosureSummary>How outcomes are counted</DisclosureSummary>
      <p>Each merge or direct commit on the saved default branch counts once across all contributors.
        Dates use universal time. Git identifies explicit reversals. Recent changes have had less time to be reverted.</p>
      <p>A success passes its behavior check and meets its user target. Costs include misses.
        Each sample needs both results and the recorded cost. Fractions show successes out of measured changes.</p>
      <p>Observations stay on this device for this checkout. When one request spans several changes, record the total once on the final change.</p>
    </Disclosure>
  </>;
}

function Results({ data, branch }: { data: Delivery; branch: string }) {
  const state = useObservations(data);
  const { selected, saved, errors, editing, open } = state;
  function show(id: string | null, notice = "") {
    open(id, notice);
    const main = document.querySelector("main");
    main?.scrollTo(0, 0);
    main?.focus({ preventScroll: true });
  }
  if (!selected) return <SettingsEmpty title="No changes in either period">
    {branch} has no changes from {data.from} through {data.through}. Choose another project to compare.
  </SettingsEmpty>;
  const records = data.changes.filter(item => saved.has(item.id));
  return <>
    <Heading title={editing ? "Record an outcome" : "Outcomes"} action={editing
      ? <Button variant="outline" onClick={() => show(null)}>Back to comparison</Button>
      : <Button onClick={() => show(selected.id)}><Plus />Record outcome</Button>}>
      {branch} · {data.tip.slice(0, 8)} · {editing ? "Only on this device" : "Two 30-day periods ending " + data.through}
    </Heading>
    {!!errors.size && <p role="alert">Some saved observations could not be read. The comparison is incomplete.</p>}
    {state.message && <p role="status">{state.message}</p>}
    {editing ? <>
      <ChangePicker data={data} state={state} selected={selected} />
      {errors.has(selected.id) ? <p role="alert">Reopen this project to retry. The saved observation has been left intact.</p> :
        <Editor key={selected.id} name={state.prefix + selected.id} saved={saved.get(selected.id)} close={notice => show(null, notice)} />}
    </> : <>
      <Comparison data={data} saved={saved} />
      {!!records.length && <SettingsGroup title="Recorded outcomes">
        {records.map(row => <Button key={row.id} className="outcome-row" variant="ghost" size="content"
          onClick={() => show(row.id)}><span><bdi>{row.subject}</bdi><small>{row.date} · {row.id.slice(0, 8)}</small></span>
          <span>{saved.get(row.id)?.quality || "Unchecked"} · {saved.get(row.id)?.impact || "No target"}</span></Button>)}
      </SettingsGroup>}
    </>}
  </>;
}

export function Outcomes({ report }: ProjectReport) {
  if (!report.delivery) return <SettingsEmpty title="Delivery history unavailable">
    Choose a project with a saved default branch and full Git history. Elpis reads the local copy without fetching.
  </SettingsEmpty>;
  return <Results data={report.delivery} branch={report.git.base ?? "Default branch"} />;
}
