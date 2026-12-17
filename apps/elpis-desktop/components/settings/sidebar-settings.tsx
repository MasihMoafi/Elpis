"use client";

import { Fragment, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { ReorderItem, useReorder } from "@/components/reorder";
import { SettingRow, SettingsDisclosure, SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/lib/error-text.mts";
import { move } from "@/lib/nav-order";
import { savePreferences, usePreferences } from "@/lib/preferences";
import {
  SCHEDULE_LABEL,
  SIDEBAR_SECTIONS,
  orderedSidebarPages,
  resetSidebarPages,
  saveSidebarPageOrder,
  setSidebarPageDisplay,
  setSidebarSection,
  setVisiblePageIcons,
  sidebarPageDisplay,
  visibleSidebarPages,
  type SidebarPageDisplay,
  type SidebarPageKey,
} from "@/lib/sidebar-sections";

const displayOptions = [
  ["labeled", "Icon and text"],
  ["icon", "Icon only"],
  ["hidden", "Hidden"],
] as const satisfies readonly (readonly [SidebarPageDisplay, string])[];

export function SidebarSettings() {
  const preferences = usePreferences();
  const [error, setError] = useState("");
  const pages = orderedSidebarPages(preferences);
  const ids = pages.map(page => page.id);
  const visible = visibleSidebarPages(preferences);
  const pageCount = visible.length;
  const iconsOnly = pageCount > 0 && visible.every(id => sidebarPageDisplay(preferences, id) === "icon");
  const sectionCount = SIDEBAR_SECTIONS.filter(([key]) => preferences[key]).length;
  function save(write: () => void) {
    try {
      write();
      setError("");
    } catch (cause) {
      setError(errorText(cause, "Could not save sidebar settings. Try again."));
    }
  }
  function displayChoice(id: SidebarPageKey, name: string) {
    return (
      <OptionSelect
        className="settings-page-display"
        id={`sidebar-page-${id}`}
        aria-label={`${name} sidebar display`}
        value={sidebarPageDisplay(preferences, id)}
        onChange={event => {
          const choice = displayOptions.find(([value]) => value === event.target.value);
          if (choice) save(() => setSidebarPageDisplay(id, choice[0]));
        }}
      >
        {displayOptions.filter(([value]) => id !== "schedule" || value !== "labeled").map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </OptionSelect>
    );
  }
  function movePage(id: string, place: Parameters<typeof move>[2]) {
    save(() => saveSidebarPageOrder(move(ids, id, place)));
  }
  const reorder = useReorder({
    dragType: "text/x-elpis-page",
    order: () => ids,
    onMove: movePage,
  });

  return (
    <SettingsDisclosure
      title="Sidebar sections"
      summary={`${pageCount} ${pageCount === 1 ? "page" : "pages"} · ${sectionCount} chat ${sectionCount === 1 ? "section" : "sections"}`}
    >
      <SettingRow
        title={<h3>Pages</h3>}
        description="Drag pages or press Alt + ↑ or ↓ to reorder them. New chat stays first."
      >
        <Button
          type="button"
          variant="outline"
          disabled={!pageCount}
          onClick={() => save(() => setVisiblePageIcons(!iconsOnly))}
        >
          {iconsOnly ? "Icons and text" : "All icons"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => save(resetSidebarPages)}>
          Reset pages
        </Button>
      </SettingRow>
      {pages.map(({ id, name }, index) => (
        <Fragment key={id}>
          <ReorderItem reorder={reorder} itemId={id} render={<div />}>
            <SettingRow
              title={
                <label htmlFor={`sidebar-page-${id}`} className="flex items-center gap-2">
                  <GripVertical aria-hidden="true" className="size-4 shrink-0 cursor-grab text-muted-foreground" />
                  {name}
                </label>
              }
            >
              <div className="flex items-center gap-1 pe-1">
                {([-1, 1] as const).map(by => {
                  const label = `Move ${name} ${by < 0 ? "up" : "down"}`;
                  return (
                    <Button
                      key={by}
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={label}
                      title={label}
                      disabled={!pages[index + by]}
                      onClick={() => movePage(id, { by })}
                    >
                      {by < 0 ? <ArrowUp /> : <ArrowDown />}
                    </Button>
                  );
                })}
              </div>
              {displayChoice(id, name)}
            </SettingRow>
          </ReorderItem>
          {id === "canvas" && (
            <SettingRow
              title={<label htmlFor="sidebar-page-schedule">{SCHEDULE_LABEL}</label>}
              description={`Appears beside ${name}. Showing it also shows ${name}.`}
            >
              {displayChoice("schedule", SCHEDULE_LABEL)}
            </SettingRow>
          )}
        </Fragment>
      ))}
      <SettingRow title={<h3>Chat sections</h3>} description="You can still search hidden chats." />
      {SIDEBAR_SECTIONS.map(([key, title, label]) => (
        <SettingRow key={key} title={<label htmlFor={key}>{title}</label>}>
          <Switch
            id={key}
            aria-label={label ?? `Show ${title} in the sidebar`}
            checked={preferences[key]}
            onCheckedChange={value => save(() => setSidebarSection(key, value))}
          />
        </SettingRow>
      ))}
      <SettingRow title={<label htmlFor="sidebarSectionIcons">Use section icons</label>}>
        <Switch
          id="sidebarSectionIcons"
          aria-label="Use section icons"
          checked={preferences.sidebarSectionIcons}
          onCheckedChange={sidebarSectionIcons => save(() => savePreferences({ sidebarSectionIcons }))}
        />
      </SettingRow>
      {error && <div className="px-4 pb-3"><SettingsNotice tone="alert">{error}</SettingsNotice></div>}
    </SettingsDisclosure>
  );
}
