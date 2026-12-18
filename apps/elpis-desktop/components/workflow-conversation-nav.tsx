import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { motherChatId, workflowMembers, type WorkflowRun } from "@/lib/workflow-identity";

export function WorkflowConversationNav({ run, selected, title, back, open }: {
  run: WorkflowRun;
  selected: string;
  title: string;
  back: () => void;
  open: (id: string) => void;
}) {
  const members = workflowMembers(run);
  const latest = motherChatId(run);
  const counts = new Map<string, number>();
  const entries = members.map(({ threadId, title, mother }) => {
    const name = mother ? "Mother" : title;
    const number = (counts.get(name) ?? 0) + 1;
    counts.set(name, number);
    const label = mother
      ? threadId === latest ? "Mother · Latest" : "Mother · Review " + number
      : name + (number > 1 ? " · Attempt " + number : "");
    return { id: threadId, label, mother };
  });
  const choices = [
    { id: run.rootThreadId, label: run.chatHosted ? "Original chat" : "Run details" },
    ...entries.filter(entry => entry.mother),
    ...entries.filter(entry => !entry.mother),
  ];
  return (
    <nav className="workflow-conversation-nav" aria-label="Workflow conversations">
      <Button variant="outline" size="sm" onClick={back}>Back to workflow</Button>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      {choices.length > 1 && (
        <OptionSelect aria-label="Workflow conversation" size="sm" value={selected}
          className="min-w-0 max-w-full" onChange={event => {
            const id = event.target.value;
            if (id !== selected && choices.some(choice => choice.id === id)) open(id);
          }}>
          {choices.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </OptionSelect>
      )}
    </nav>
  );
}
