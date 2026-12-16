"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { OptionSelect } from "@/components/ui/option-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { TeamScope } from "@/lib/sessions-map";

export function TeamFilter({ scopes, value, onChange }: {
  scopes: TeamScope[];
  value: string;
  onChange: (value: string, leads: string[]) => void;
}) {
  const teams = scopes.filter(scope => scope.lead);
  const scope = scopes.find(item => item.value === value);
  const picked = scope?.lead || value.startsWith("picked:")
    ? teams.filter(team => scope?.members.has(team.value)).map(team => team.value) : [];
  return (
    <>
      <OptionSelect aria-label="Filter teams" size="sm" className="max-w-60" value={value}
        onChange={event => {
          if (event.target.value !== value) onChange(event.target.value, []);
        }}>
        {scopes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </OptionSelect>
      {teams.length > 1 && (
        <Popover>
          <PopoverTrigger render={<Button type="button" size="sm" variant="ghost" />}>
            Choose teams
          </PopoverTrigger>
          <PopoverContent aria-label="Choose teams" className="max-h-(--available-height) overflow-auto p-2">
            {teams.map(team => (
              <label key={team.value} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-3 py-1 text-sm hover:bg-muted">
                <Checkbox aria-label={team.label} checked={picked.includes(team.value)}
                  onCheckedChange={checked => onChange("all", checked
                    ? [...picked, team.value] : picked.filter(id => id !== team.value))} />
                <span dir="auto" className="min-w-0 wrap-anywhere">{team.label}</span>
              </label>
            ))}
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
