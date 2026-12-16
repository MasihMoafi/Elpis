"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDelete } from "@/components/confirm-delete";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import {
  Choice,
  Segmented,
  SettingRow,
  SettingsGroup,
  SettingsHeader,
  SettingsNotice,
} from "@/components/settings/rows";
import { ReadingWidth } from "@/components/settings/reading-width";
import { savePreferences, usePreferences, type Accent, type Preferences } from "@/lib/preferences";
import {
  BUILT_IN_THEMES,
  parseCustomThemes,
  STARTER_THEME,
  THEME_COLORS,
  validTheme,
  type CustomTheme,
  type ThemeColor,
} from "@/lib/theme-palettes";
import { codeFontProblem, textFont, type ChatFont, type ReadingStep } from "@/lib/reading";
import { errorText } from "@/lib/error-text.mts";

export type ThemeChoice = "system" | "light" | "dark";
const OPTIONS: { value: ThemeChoice; label: string; icon: React.ReactNode }[] = [
  { value: "system", label: "System", icon: <Monitor /> },
  { value: "light", label: "Light", icon: <Sun /> },
  { value: "dark", label: "Dark", icon: <Moon /> },
];
const SIZES: { value: ReadingStep; label: string }[] = [
  { value: "s", label: "Small" },
  { value: "m", label: "Medium" },
  { value: "l", label: "Large" },
];
// Probe only local faces. The app does not request access to the user's font inventory.
const LOCAL_FONTS = [
  "Arial", "Atkinson Hyperlegible", "Avenir Next", "B Nazanin", "Cantarell", "DejaVu Sans", "DejaVu Serif",
  "Estedad", "Fira Sans", "Georgia", "IBM Plex Sans", "IRANSans", "Lato", "Liberation Sans", "Liberation Serif",
  "Noto Naskh Arabic", "Noto Sans", "Noto Sans Arabic", "Noto Serif", "Open Sans", "Roboto", "Sahel",
  "Segoe UI", "Source Sans 3", "Source Serif 4", "Tahoma", "Times New Roman", "Ubuntu", "Vazirmatn", "Verdana",
];

function useInstalledFonts() {
  const [fonts, setFonts] = useState<string[]>([]);
  useEffect(() => {
    if (typeof FontFace === "undefined") return;
    let active = true;
    const checks = LOCAL_FONTS.map(async name => {
      const face = new FontFace("ElpisPreview", `local("${name}"), local("${name} Regular")`);
      await face.load();
      return name;
    });
    void Promise.allSettled(checks).then(results => {
      if (active) setFonts(results.flatMap(result => result.status === "fulfilled" ? [result.value] : []));
    });
    return () => { active = false; };
  }, []);
  return fonts;
}

const ACCENTS: { value: Accent; label: string }[] = [
  { value: "amber", label: "Amber (default)" },
  { value: "blue", label: "Blue" },
  { value: "teal", label: "Teal" },
  { value: "green", label: "Green" },
  { value: "violet", label: "Violet" },
  { value: "rose", label: "Rose" },
  { value: "orange", label: "Orange" },
];

/** Theme for this app window (System follows the operating system and changes with it), and reading options:
 * transcript width, text sizes and fonts (lib/reading.ts). All saved on this device. */
export function AppearanceSettings({ theme, onTheme }: { theme: ThemeChoice; onTheme: (theme: ThemeChoice) => void }) {
  const preferences = usePreferences();
  const fonts = useInstalledFonts();
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState<CustomTheme | null>(null);
  const save = (patch: Partial<Preferences>) => {
    setNotice("");
    try {
      savePreferences(patch);
      return true;
    } catch (cause) {
      setNotice(`Could not save this preference: ${errorText(cause)}`);
      return false;
    }
  };
  // Font discovery and unrelated preference changes must not reset an unfinished theme.
  const savedThemes = useMemo(() => parseCustomThemes(preferences.customThemes), [preferences.customThemes]);
  const themes = [...BUILT_IN_THEMES, ...savedThemes];
  const selectedId = themes.some(item => item.id === preferences.selectedPalette)
    ? preferences.selectedPalette
    : "elpis";
  const selectedTheme = savedThemes.find(item => item.id === selectedId) ?? null;
  const createTheme = () => {
    const source = themes.find(item => item.id === selectedId) ?? STARTER_THEME;
    const id = `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const created = {
      ...source,
      id,
      name: `My theme ${savedThemes.length + 1}`,
      light: { ...source.light },
      dark: { ...source.dark },
    };
    save({ customThemes: JSON.stringify([...savedThemes, created]), selectedPalette: id });
  };
  const saveTheme = (updated: CustomTheme) =>
    save({ customThemes: JSON.stringify(savedThemes.map(item => (item.id === updated.id ? updated : item))) });
  return (
    <div aria-label="Appearance">
      <SettingsHeader title="Appearance" description="Saved on this device." />
      <SettingsGroup title="Colours and shape">
        <SettingRow title="Theme" description="Use light or dark, or follow your system.">
          <Segmented label="Theme" value={theme} options={OPTIONS} onChange={onTheme} />
        </SettingRow>
        <SettingRow
          title="Corner style"
          description="Rounded gives controls smooth edges. Sharp and Cut keep straight edges."
        >
          <Segmented
            label="Corner style"
            value={preferences.cornerStyle}
            options={[
              { value: "cut", label: "Cut" },
              { value: "sharp", label: "Sharp" },
              { value: "rounded", label: "Rounded" },
            ]}
            onChange={cornerStyle => save({ cornerStyle })}
          />
        </SettingRow>
        <SettingRow title="Colorful" description="Give each sidebar chat a stable title colour. Colours you choose take priority.">
          <Switch
            aria-label="Colorful"
            checked={preferences.colorfulChats}
            onCheckedChange={colorfulChats => save({ colorfulChats })}
          />
        </SettingRow>
        <SettingRow title="Colour palette" description="Choose Elpis colours or make and save your own full theme.">
          <div className="settings-palette-controls flex w-52 min-w-0 max-w-full flex-col gap-2 [&>.settings-choice]:w-full">
            <Choice
              label="Theme palette"
              value={selectedId}
              options={[
                { value: "elpis", label: "Elpis" },
                ...themes.map(item => ({ value: item.id, label: item.name })),
              ]}
              onChange={selectedPalette => save({ selectedPalette })}
            />
            <Button type="button" variant="outline" onClick={createTheme}>
              Create theme
            </Button>
          </div>
        </SettingRow>
        {selectedId === "elpis" && (
          <SettingRow title="Accent colour" description="Highlights, links and controls in every view.">
            <Choice
              label="Accent colour"
              value={preferences.accent}
              options={ACCENTS}
              onChange={accent => save({ accent })}
            />
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="Layout">
        <ReadingWidth scope="chat" preferences={preferences} save={save} />
        <ReadingWidth scope="settings" preferences={preferences} save={save} />
      </SettingsGroup>
      <SettingsGroup title="Fonts and text size">
        <SettingRow title="Interface font" description="Menus, sidebars and panels.">
          <FontChoice scope="interface" preferences={preferences} fonts={fonts} save={save} />
        </SettingRow>
        <SettingRow
          title="Chat font"
          description={<span className="chat-font-preview">Messages and the text you type.</span>}
        >
          <FontChoice scope="chat" preferences={preferences} fonts={fonts} save={save} />
        </SettingRow>
        <SettingRow title="Transcript text size" description="Size of the conversation transcript text.">
          <Segmented
            label="Transcript text size"
            value={preferences.transcriptSize}
            options={SIZES}
            onChange={transcriptSize => save({ transcriptSize })}
          />
        </SettingRow>
        <SettingRow title="Interface size" description="Size of text across menus, sidebars, and panels.">
          <Segmented
            label="Interface size"
            value={preferences.interfaceSize}
            options={SIZES}
            onChange={interfaceSize => save({ interfaceSize })}
          />
        </SettingRow>
        <SettingRow title="Code size" description="Text size in code blocks, file editors, diffs, and terminals.">
          <Segmented
            label="Code size"
            value={preferences.codeSize}
            options={SIZES}
            onChange={codeSize => save({ codeSize })}
          />
        </SettingRow>
        <CodeFont font={preferences.codeFont} onSave={codeFont => save({ codeFont })} />
      </SettingsGroup>
      {selectedTheme && (
        <ThemeEditor theme={selectedTheme} onSave={saveTheme} onDelete={() => setDeleting(selectedTheme)} />
      )}
      <ConfirmDelete
        request={deleting}
        names={deleting ? [deleting.name] : []}
        noun="theme"
        description="This removes the saved theme and returns to the Elpis palette."
        onDelete={removed => {
          savePreferences({
            customThemes: JSON.stringify(savedThemes.filter(item => item.id !== removed.id)),
            selectedPalette: "elpis",
          });
        }}
        onClose={() => setDeleting(null)}
      />
      {notice && <SettingsNotice tone="alert">{notice}</SettingsNotice>}
    </div>
  );
}

function FontChoice({
  scope, preferences, fonts, save,
}: {
  scope: "interface" | "chat";
  preferences: Preferences;
  fonts: string[];
  save: (patch: Partial<Preferences>) => boolean;
}) {
  const chat = scope === "chat";
  const label = chat ? "Chat font" : "Interface font";
  const choice = chat ? preferences.chatFont : preferences.interfaceFont;
  const name = (chat ? preferences.chatFontName : preferences.interfaceFontName).trim();
  const triggerId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const problem = draft === null ? null : codeFontProblem(draft);
  const saved = name && !codeFontProblem(name) ? name : "";
  const installed = fonts.find(family => family.toLowerCase() === saved.toLowerCase());
  const families = saved && !installed ? [saved, ...fonts] : fonts;
  const fallback = chat ? "default" : "sans";
  const selectedKey = choice !== "custom" ? choice : saved ? `local:${installed ?? saved}` : fallback;
  const options: { value: ChatFont; label: string; family?: string }[] = [
    ...(chat ? [{ value: "default" as const, label: "Match interface" }] : []),
    { value: "sans", label: chat ? "Inter" : "Inter (default)" },
    { value: "system", label: "System" },
    { value: "mono", label: "Monospace" },
    ...families.map(family => ({ value: "custom" as const, label: family, family })),
    { value: "custom", label: "Other installed font…" },
    { value: "serif", label: "Serif" },
  ];
  const optionKey = (option: (typeof options)[number]) => option.family ? `local:${option.family}` : option.value;
  function closeDraft() {
    setDraft(null);
    document.getElementById(triggerId)?.focus();
  }
  function saveName(family: string) {
    const success = save(chat
      ? { chatFont: "custom", chatFontName: family }
      : { interfaceFont: "custom", interfaceFontName: family });
    if (success && draft !== null) closeDraft();
  }
  return (
    <>
      <OptionSelect
        id={triggerId}
        aria-label={label}
        className="settings-choice"
        finalFocus={input}
        value={selectedKey}
        onChange={event => {
          const selected = options.find(option => optionKey(option) === event.target.value);
          if (!selected) return;
          if (selected.family) return saveName(selected.family);
          if (selected.value === "custom") return setDraft(name);
          const success = chat
            ? save({ chatFont: selected.value })
            : selected.value !== "default" && save({ interfaceFont: selected.value });
          if (success) setDraft(null);
        }}
      >
        {options.map(option => (
          <option key={optionKey(option)} value={optionKey(option)}>
            <span
              className="truncate"
              title={option.label}
              style={{ fontFamily: textFont(option.value, option.family, "var(--ui-font)") }}
            >
              {option.label}
            </span>
          </option>
        ))}
      </OptionSelect>
      {draft !== null && (
        <form className="flex min-w-0 flex-wrap gap-2" onSubmit={event => {
          event.preventDefault();
          if (!problem && draft.trim()) saveName(draft.trim());
        }}>
          <Input
            ref={input}
            aria-label={`${label} name`}
            className="w-56 max-w-full"
            placeholder="Installed family name"
            value={draft}
            aria-invalid={!!problem}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape") {
                event.stopPropagation();
                closeDraft();
              }
            }}
          />
          <Button type="submit" variant="outline" aria-label={`Save ${label.toLowerCase()}`} disabled={!!problem || !draft.trim()}>
            Save
          </Button>
          <Button type="button" variant="ghost" onClick={closeDraft}>Cancel</Button>
          {problem && <SettingsNotice tone="alert">{problem}</SettingsNotice>}
        </form>
      )}
    </>
  );
}

function ThemeEditor({
  theme,
  onSave,
  onDelete,
}: {
  theme: CustomTheme;
  onSave: (theme: CustomTheme) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(theme);
  useEffect(() => {
    setDraft(theme);
  }, [theme]);
  const valid = validTheme(draft),
    changed = JSON.stringify(draft) !== JSON.stringify(theme);
  const setColor = (mode: "light" | "dark", key: ThemeColor, value: string) =>
    setDraft(current => ({ ...current, [mode]: { ...current[mode], [key]: value } }));
  const colorFields = (mode: "light" | "dark") =>
    THEME_COLORS.map(({ key, label }) => {
      const value = draft[mode][key],
        color = /^#[\da-f]{6}$/i.test(value) ? value : "#000000"; // ui-check-ignore: fallback data for the native colour input
      const modeName = mode === "light" ? "Light" : "Dark";
      return (
        <label
          key={key}
          className="grid min-w-0 settings-theme-color items-center gap-2 text-sm"
        >
          <span>{label}</span>
          <input
            aria-label={`${modeName} ${label} picker`}
            className="h-8 w-9 cursor-pointer rounded-md border border-input bg-transparent p-1"
            type="color"
            value={color}
            onChange={event => setColor(mode, key, event.target.value)}
          />
          <Input
            aria-label={`${modeName} ${label} hex`}
            value={value}
            maxLength={7}
            aria-invalid={!/^#[\da-f]{6}$/i.test(value) || undefined}
            onChange={event => setColor(mode, key, event.target.value)}
          />
        </label>
      );
    });
  return (
    <SettingsGroup
      title="Build your theme"
      description="Set the full palette for light and dark mode. Colours apply across the app when saved."
    >
      <SettingRow title="Theme name" description="Up to 40 characters.">
        <Input
          aria-label="Theme name"
          maxLength={40}
          value={draft.name}
          aria-invalid={!draft.name.trim() || draft.name.trim().length > 40 || undefined}
          onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
        />
      </SettingRow>
      <SettingRow
        stacked
        title="Light theme colors"
        description="Used when Theme is set to Light, or System follows a light appearance."
      >
        <div className="settings-theme-colors">{colorFields("light")}</div>
      </SettingRow>
      <SettingRow
        stacked
        title="Dark theme colors"
        description="Used when Theme is set to Dark, or System follows a dark appearance."
      >
        <div className="settings-theme-colors">{colorFields("dark")}</div>
      </SettingRow>
      {!valid && (
        <p className="text-sm text-destructive" role="alert">
          Use a theme name and six-digit hex colours before saving.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="destructive" onClick={onDelete}>
          Delete theme
        </Button>
        <Button
          type="button"
          disabled={!valid || !changed}
          onClick={() => onSave({ ...draft, name: draft.name.trim() })}
        >
          Save theme
        </Button>
      </div>
    </SettingsGroup>
  );
}

/** One monospace family name for code, diffs and the terminal; empty is Elpis's own. A name that could not be one family
 * is refused here and never saved. */
function CodeFont({ font, onSave }: { font: string; onSave: (font: string) => void }) {
  const [text, setText] = useState(font),
    [problem, setProblem] = useState("");
  useEffect(() => {
    setText(font);
  }, [font]);
  function submit(event: React.FormEvent) {
    event.preventDefault();
    const refused = codeFontProblem(text);
    setProblem(refused ?? "");
    if (!refused) onSave(text.trim());
  }
  return (
    <SettingRow
      title="Code font"
      description={
        problem ? (
          <span className="text-destructive" role="alert">
            {problem}
          </span>
        ) : (
          "Set a custom monospace font for code and terminal."
        )
      }
    >
      <form className="flex min-w-0 flex-wrap gap-2" onSubmit={submit}>
        <Input
          aria-label="Code font"
          className="w-56 max-w-full"
          value={text}
          placeholder="JetBrains Mono"
          maxLength={120}
          aria-invalid={problem ? true : undefined}
          onChange={event => {
            setText(event.target.value);
            setProblem("");
          }}
        />
        <Button type="submit" variant="outline" aria-label="Save code font" disabled={text.trim() === font}>
          Save
        </Button>
        {font && (
          <Button
            type="button"
            variant="ghost"
            aria-label="Reset code font"
            onClick={() => {
              setProblem("");
              onSave("");
            }}
          >
            Reset
          </Button>
        )}
      </form>
    </SettingRow>
  );
}
