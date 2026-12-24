import { useEffect, useRef, useState } from "react";
import { BRAND_COLOR_ROLES, BRAND_FONT_ROLES, BRAND_LOGO_GROUNDS, BRAND_LOGO_VARIANTS } from "@genmotion/shared";
import type { BrandColor, BrandFont, BrandFontFile, BrandLogo } from "@genmotion/shared";
import { Modal } from "@/components/modal";
import { Button, Input, Spinner, cx } from "@/components/ui";
import { ColorPicker } from "../../components/color-picker";
import { useBrandMutations, useBrandUpload } from "../../lib/use-brands";
import type { BrandDetail } from "../../../electron/brands/service";
import { brandAssetUrl } from "./brand-swatches";
import { ImportBrand } from "./import-brand";
import { FONT_FILE, readFontFilename } from "../../lib/font-file";
import { IMAGE_FILE, LogoTile } from "./logo-image";

/**
 * A project's brand: its website, colours, fonts and logos.
 *
 * Edits save on blur rather than behind a Save button: every field here is
 * independent, and a brand is something people come back to and change one
 * value in. The agent picks up a change on the next turn, and any open project
 * using the brand has its `components/brand.ts` rewritten immediately — which
 * is why there is no "apply to projects" step either.
 */

function PlusIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function TrashIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0 1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
    </svg>
  );
}

/** "Guessed from their site", kept visible long after the import. */
function GuessTag({ source }: { source: string }) {
  if (source !== "import") return null;
  return (
    <span
      className="rounded bg-surface-raised px-1.5 py-0.5 text-[0.714rem] text-text-tertiary"
      title="Read off their website when the brand was created. Worth confirming."
    >
      guessed
    </span>
  );
}

/* ------------------------------------------------------------------- table */

/** A cell's input: no box of its own, because the table already draws one. */
const CELL =
  "h-11 w-full min-w-0 bg-transparent text-[0.929rem] text-text-primary outline-none placeholder:text-text-tertiary";

/** Lights the cell being edited, in place of a focus ring on the bare input. */
const CELL_BOX = "border-l border-border transition-colors focus-within:bg-white/[0.04]";

/**
 * A table's own copy of the list it edits.
 *
 * A cell saves as it loses focus, so the press that leaves it is often another
 * edit (Add, Remove) landing before the first has come back. Building that one
 * from the stored list would undo what was just typed.
 */
function useRows<T>(stored: T[], saving: boolean, onSave: (next: T[]) => void) {
  const [rows, setRows] = useState(stored);
  const latest = useRef(rows);
  const show = (change: (current: T[]) => T[]) => {
    latest.current = change(latest.current);
    setRows(latest.current);
  };
  // Back to what is stored once nothing is on its way there. That also puts
  // the table right when a save is refused.
  useEffect(() => {
    if (!saving) show(() => stored);
  }, [stored, saving]);

  return {
    rows,
    /** Change what is on screen only, for an edit something else will store. */
    show,
    update: (change: (current: T[]) => T[]) => {
      show(change);
      onSave(latest.current);
    },
    /** Change one row and save. */
    edit: (index: number, fields: Partial<T>) => {
      show((all) => all.map((row, i) => (i === index ? { ...row, ...fields } : row)));
      onSave(latest.current);
    },
  };
}

/** Edge to edge: the first column starts on the heading's own left edge. */
function Table({
  columns,
  children,
}: {
  columns: { label: string; width?: string }[];
  children: React.ReactNode;
}) {
  return (
    <table className="w-full table-fixed border-y border-border text-left">
      <colgroup>
        {columns.map((c) => (
          <col key={c.label} className={c.width} />
        ))}
        <col className="w-12" />
      </colgroup>
      <thead>
        <tr className="h-9 border-b border-border text-[0.786rem] text-text-tertiary">
          {columns.map((c, i) => (
            <th key={c.label} scope="col" className={cx("font-normal", i === 0 ? "pl-6" : "border-l border-border pl-3")}>
              {c.label}
            </th>
          ))}
          <th scope="col">
            <span className="sr-only">Remove</span>
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function SelectCell({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <td className={CELL_BOX}>
      <span className="relative block">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={label}
          disabled={disabled}
          className={cx(CELL, "cursor-pointer appearance-none pl-3 pr-8 disabled:cursor-default disabled:opacity-50")}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <svg viewBox="0 0 16 16" className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M4 6.5 8 10.5 12 6.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </td>
  );
}

/** The schema's words, capitalised to sit in a menu. */
const asOptions = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));

/** Shown on the row's hover or focus: a column of bins is a column of noise. */
function RemoveCell({ label, onRemove, disabled }: { label: string; onRemove: () => void; disabled?: boolean }) {
  return (
    <td className="text-center">
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Remove ${label}`}
        className="rounded-md p-1.5 align-middle text-text-tertiary opacity-0 outline-none transition hover:bg-surface-hover hover:text-danger focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent/40 group-focus-within:opacity-100 group-hover:opacity-100"
      >
        <TrashIcon className="size-3.5" />
      </button>
    </td>
  );
}

/**
 * Held at the bottom of the pane, so adding never means scrolling to the end.
 *
 * Which leaves a new row landing behind it, out of sight, so it is brought
 * into view when the count goes up.
 */
function AddRow({
  count,
  onClick,
  disabled,
  busy,
  children,
}: {
  count: number;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  children: React.ReactNode;
}) {
  const row = useRef<HTMLTableRowElement>(null);
  const before = useRef(count);
  useEffect(() => {
    if (count > before.current) row.current?.previousElementSibling?.scrollIntoView({ block: "nearest" });
    before.current = count;
  }, [count]);

  return (
    <tr ref={row}>
      {/* Its top line is drawn here: a collapsed border belongs to the table and
          stays behind when the cell sticks. Opaque, so it covers the last
          row's own line rather than doubling it. */}
      <td
        colSpan={4}
        className="sticky bottom-0 z-10 bg-surface p-0 before:absolute before:inset-x-0 before:-top-px before:h-px before:bg-surface-hover"
      >
        <button
          type="button"
          disabled={disabled || busy}
          onClick={onClick}
          className="flex h-11 w-full items-center gap-2 pl-6 text-[0.929rem] text-text-secondary outline-none transition-colors hover:bg-white/[0.03] hover:text-text-primary focus-visible:bg-white/[0.04] disabled:opacity-50"
        >
          {busy ? (
            <Spinner className="size-4" />
          ) : (
            <PlusIcon className="size-4" />
          )}
          {children}
        </button>
      </td>
    </tr>
  );
}

/* ------------------------------------------------------------------ colours */

const COLOR_ROLES = asOptions(BRAND_COLOR_ROLES);

function ColorTable({
  colors,
  saving,
  onSave,
}: {
  colors: BrandColor[];
  saving: boolean;
  onSave: (next: BrandColor[]) => void;
}) {
  const { rows, update, edit } = useRows(colors, saving, onSave);

  return (
    <Table columns={[{ label: "Name" }, { label: "Color", width: "w-52" }, { label: "Used for", width: "w-36" }]}>
      {/* Keyed by position, not by value. A key containing the hex made every
          change of colour a new row, which unmounted the open picker the
          moment you dragged in it. Nothing here reorders, and a row's drafts
          follow its props, so the index is a stable identity. */}
      {rows.map((color, i) => (
        <ColorRow
          key={i}
          color={color}
          swatches={rows.filter((_, j) => j !== i).map((c) => c.hex)}
          onChange={(fields) => edit(i, fields)}
          onRemove={() => update((all) => all.filter((_, j) => j !== i))}
        />
      ))}
      <AddRow
        count={rows.length}
        // The schema's own limit.
        disabled={rows.length >= 24}
        onClick={() =>
          update((all) => [...all, { hex: "#000000", role: all.length === 0 ? "primary" : "other", source: "user" }])
        }
      >
        Add color
      </AddRow>
    </Table>
  );
}

function ColorRow({
  color,
  swatches,
  onChange,
  onRemove,
}: {
  color: BrandColor;
  /** The rest of the palette, offered in the picker as one-click chips. */
  swatches: string[];
  onChange: (fields: Partial<BrandColor>) => void;
  onRemove: () => void;
}) {
  const [hex, setHex] = useState(color.hex);
  useEffect(() => setHex(color.hex), [color.hex]);
  const [name, setName] = useState(color.name ?? "");
  useEffect(() => setName(color.name ?? ""), [color.name]);

  const commitHex = () => {
    const value = hex.trim().startsWith("#") ? hex.trim() : `#${hex.trim()}`;
    // Only a hex that parses is committed. A half-typed value reverting is
    // better than a brand file that will not load, which is what an invalid
    // one does to the whole screen.
    if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) {
      setHex(color.hex);
      return;
    }
    setHex(value);
    if (value.toLowerCase() !== color.hex.toLowerCase()) onChange({ hex: value, source: "user" });
  };
  const commitName = () => {
    const next = name.trim();
    setName(next);
    if (next !== (color.name ?? "")) onChange({ name: next || undefined });
  };
  const label = color.name ?? color.hex;

  return (
    <tr className="group border-b border-border">
      <td className="transition-colors focus-within:bg-white/[0.04]">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          maxLength={60}
          placeholder="Untitled"
          aria-label="Color name"
          className={cx(CELL, "pl-6 pr-3")}
        />
      </td>
      <td className={CELL_BOX}>
        <div className="flex items-center gap-2.5 pl-3 pr-3">
          <ColorPicker
            value={color.hex.slice(0, 7)}
            label={`Pick ${label}`}
            swatches={swatches}
            onChange={(next) => onChange({ hex: next, source: "user" })}
          />
          <input
            value={hex}
            onChange={(e) => setHex(e.target.value)}
            onBlur={commitHex}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            spellCheck={false}
            aria-label="Hex value"
            className={cx(CELL, "font-mono")}
          />
          <GuessTag source={color.source} />
        </div>
      </td>
      <SelectCell
        value={color.role}
        options={COLOR_ROLES}
        onChange={(role) => onChange({ role: role as BrandColor["role"] })}
        label="What this color is for"
      />
      <RemoveCell label={label} onRemove={onRemove} />
    </tr>
  );
}

/* ------------------------------------------------------------------- fonts */

const FONT_ROLES = asOptions(BRAND_FONT_ROLES);

/** The schema's own limit. */
const MAX_FONT_FILES = 12;

function FontTable({
  fonts,
  saving,
  onSave,
  onUpload,
  onRemoveFile,
}: {
  fonts: BrandFont[];
  saving: boolean;
  onSave: (next: BrandFont[]) => void;
  /** Stores the files, up to `room` of them, and answers with what landed. */
  onUpload: (files: File[], room: number) => Promise<BrandFontFile[]>;
  onRemoveFile: (file: string) => void;
}) {
  /** The row files are going up for. */
  const [uploading, setUploading] = useState<number | null>(null);
  const { rows, show, update, edit } = useRows(fonts, saving || uploading !== null, onSave);
  const addFiles = async (index: number, files: File[], room: number) => {
    setUploading(index);
    const added = await onUpload(files, room);
    if (added.length > 0)
      update((all) => all.map((f, i) => (i === index ? { ...f, files: [...f.files, ...added] } : f)));
    setUploading(null);
  };
  /**
   * A row that has been added but not named yet.
   *
   * Kept apart from the list, because a font with no family is not a thing:
   * the agent would be handed an empty string to set type in. It becomes a
   * font when it has a name, and goes away if it is left without one.
   */
  const [draft, setDraft] = useState<{ family: string; role: BrandFont["role"] } | null>(null);
  const finish = () => {
    const family = draft?.family.trim();
    if (draft && family) update((all) => [...all, { role: draft.role, family, files: [], source: "user" }]);
    setDraft(null);
  };

  return (
    <Table columns={[{ label: "Name" }, { label: "Used for", width: "w-36" }, { label: "Files", width: "w-40" }]}>
      {/* By position, as the colours are: renaming must not remount the row. */}
      {rows.map((font, i) => (
        <FontRow
          key={i}
          font={font}
          busy={uploading === i}
          // Held while files go up: they are on their way to a row by number.
          locked={uploading !== null}
          onChange={(fields) => edit(i, fields)}
          onRemove={() => update((all) => all.filter((_, j) => j !== i))}
          onFiles={(files) => void addFiles(i, files, MAX_FONT_FILES - font.files.length)}
          onRemoveFile={(file) => {
            show((all) => all.map((f) => ({ ...f, files: f.files.filter((x) => x.file !== file) })));
            onRemoveFile(file);
          }}
        />
      ))}
      {draft && (
        <tr
          className="group border-b border-border"
          // A press on the row's bare parts keeps the focus where it is, or it
          // would count as leaving and take the unnamed row away.
          onMouseDown={(e) => !(e.target as Element).closest("input, select, button") && e.preventDefault()}
          // Left for good: not moved on to this row's own controls, and not
          // the window losing focus to a file dialog or another app.
          onBlur={(e) => document.hasFocus() && !e.currentTarget.contains(e.relatedTarget) && finish()}
        >
          <td className="transition-colors focus-within:bg-white/[0.04]">
            <input
              autoFocus
              value={draft.family}
              onChange={(e) => setDraft({ ...draft, family: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && finish()}
              maxLength={120}
              placeholder="Family name, e.g. Inter"
              aria-label="Font name"
              className={cx(CELL, "pl-6 pr-3")}
            />
          </td>
          <SelectCell
            value={draft.role}
            options={FONT_ROLES}
            onChange={(role) => setDraft({ ...draft, role: role as BrandFont["role"] })}
            label="What this font is for"
          />
          <FontFilesCell
            count={0}
            disabled={uploading !== null}
            onFiles={(files) => {
              const named = files.find((f) => FONT_FILE.test(f.name));
              const family = draft.family.trim() || (named && readFontFilename(named.name).family);
              if (family) {
                update((all) => [...all, { role: draft.role, family, files: [], source: "user" }]);
                setDraft(null);
              }
              // With neither a name nor a font, this only says what was refused.
              void addFiles(rows.length, files, MAX_FONT_FILES);
            }}
          />
          <RemoveCell label="new font" onRemove={() => setDraft(null)} />
        </tr>
      )}
      <AddRow
        count={rows.length + (draft ? 1 : 0)}
        disabled={draft !== null || uploading !== null || rows.length >= 8}
        onClick={() => setDraft({ family: "", role: rows.length === 0 ? "display" : "body" })}
      >
        Add font
      </AddRow>
    </Table>
  );
}

/** How many real files back this family, and the way to add more. */
function FontFilesCell({
  count,
  source,
  busy,
  disabled,
  onFiles,
}: {
  count: number;
  source?: string;
  busy?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <td className={CELL_BOX}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        title="Add font files: woff2, woff, otf or ttf"
        className="flex h-11 w-full items-center gap-2 px-3 text-[0.857rem] text-text-tertiary outline-none transition-colors hover:bg-white/[0.03] hover:text-text-primary disabled:opacity-50"
      >
        {busy ? <Spinner className="size-3.5" /> : <PlusIcon className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate text-left">
          {count === 0 ? "Add files" : `${count} file${count === 1 ? "" : "s"}`}
        </span>
        {source && <GuessTag source={source} />}
      </button>
      <input
        ref={input}
        type="file"
        accept=".woff2,.woff,.otf,.ttf"
        multiple
        className="hidden"
        onChange={(e) => {
          const chosen = Array.from(e.target.files ?? []);
          if (chosen.length) onFiles(chosen);
          e.target.value = "";
        }}
      />
    </td>
  );
}

function fontFileStyle(file: BrandFontFile): string {
  const weight = file.variable ? "Variable" : (file.weight?.toString() ?? "");
  return [weight, file.style === "italic" ? "Italic" : ""].filter(Boolean).join(" ");
}

function FontRow({
  font,
  busy,
  locked,
  onChange,
  onRemove,
  onFiles,
  onRemoveFile,
}: {
  font: BrandFont;
  busy: boolean;
  locked: boolean;
  onChange: (fields: Partial<BrandFont>) => void;
  onRemove: () => void;
  onFiles: (files: File[]) => void;
  onRemoveFile: (file: string) => void;
}) {
  const [family, setFamily] = useState(font.family);
  useEffect(() => setFamily(font.family), [font.family]);

  return (
    <>
      <tr className="group border-b border-border">
        <td className="transition-colors focus-within:bg-white/[0.04]">
          <input
            value={family}
            onChange={(e) => setFamily(e.target.value)}
            onBlur={() => {
              const next = family.trim();
              // Emptied is a change of mind, not a font with no name.
              setFamily(next || font.family);
              if (next && next !== font.family) onChange({ family: next, source: "user" });
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            maxLength={120}
            aria-label="Font name"
            className={cx(CELL, "pl-6 pr-3")}
          />
        </td>
        <SelectCell
          value={font.role}
          options={FONT_ROLES}
          onChange={(role) => onChange({ role: role as BrandFont["role"] })}
          label="What this font is for"
        />
        <FontFilesCell
          count={font.files.length}
          source={font.source}
          busy={busy}
          disabled={locked}
          onFiles={onFiles}
        />
        <RemoveCell label={font.family} onRemove={onRemove} disabled={locked} />
      </tr>
      {font.files.map((file) => (
        <tr key={file.file} className="group h-9 border-b border-border text-[0.786rem] text-text-tertiary">
          <td colSpan={2} className="truncate pl-10 pr-3" title={file.file}>
            {file.file.split("/").pop()}
          </td>
          <td className="border-l border-border px-3">{fontFileStyle(file)}</td>
          <RemoveCell
            label={file.file.split("/").pop() ?? file.file}
            disabled={locked}
            onRemove={() => onRemoveFile(file.file)}
          />
        </tr>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------- logos */

const LOGO_VARIANTS = asOptions(BRAND_LOGO_VARIANTS);
const LOGO_GROUNDS = asOptions(BRAND_LOGO_GROUNDS);

/**
 * Every file in `logos/`, and how each one is meant to be used.
 *
 * One dropped into the folder in Finder is on disk but not in the brand, so
 * the agent has not been told about it. It is listed as not used until it is
 * given a type, which is what adds it.
 */
function LogoTable({
  brand,
  saving,
  uploading,
  onSave,
  onUpload,
  onRemove,
}: {
  brand: BrandDetail;
  saving: boolean;
  uploading: boolean;
  onSave: (next: BrandLogo[]) => void;
  onUpload: (files: File[]) => void;
  onRemove: (file: string) => void;
}) {
  const { rows, show, update, edit } = useRows(brand.logos, saving, onSave);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const unused = brand.files.logos.map((f) => f.file).filter((file) => !rows.some((l) => l.file === file));
  const name = (file: string) => file.split("/").pop() ?? file;

  const fileCell = (file: string, source?: string) => (
    <td className="pl-6 pr-3">
      <span className="flex h-12 items-center gap-3">
        <LogoTile src={brandAssetUrl(brand.id, file)} className="size-8 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[0.929rem] text-text-primary" title={name(file)}>
          {name(file)}
        </span>
        {source && <GuessTag source={source} />}
      </span>
    </td>
  );

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length && !uploading) onUpload(dropped);
      }}
      // The whole pane takes a drop, not only the rows.
      className={cx("min-h-full transition-colors", over && "bg-accent/5")}
    >
      <Table columns={[{ label: "Name" }, { label: "Type", width: "w-36" }, { label: "Background", width: "w-36" }]}>
        {rows.map((logo, i) => (
          <tr key={logo.file} className="group border-b border-border">
            {fileCell(logo.file, logo.source)}
            {/* Held while files go up: each upload rewrites this same list. */}
            <SelectCell
              value={logo.variant}
              options={LOGO_VARIANTS}
              onChange={(variant) => edit(i, { variant: variant as BrandLogo["variant"] })}
              label="What kind of logo this is"
              disabled={uploading}
            />
            <SelectCell
              value={logo.on}
              options={LOGO_GROUNDS}
              onChange={(on) => edit(i, { on: on as BrandLogo["on"] })}
              label="The background it is drawn for"
              disabled={uploading}
            />
            <RemoveCell
              label={name(logo.file)}
              disabled={uploading}
              onRemove={() => {
                show((all) => all.filter((l) => l.file !== logo.file));
                onRemove(logo.file);
              }}
            />
          </tr>
        ))}
        {/* Not while something is on its way: a logo just removed is still in
            the last file list, and would flash up here on its way out. */}
        {!saving &&
          unused.map((file) => (
            <tr key={file} className="group border-b border-border">
              {fileCell(file)}
              <SelectCell
                value=""
                options={[{ value: "", label: "Not used" }, ...LOGO_VARIANTS]}
                onChange={(variant) =>
                  variant &&
                  update((all) => [
                    ...all,
                    { file, variant: variant as BrandLogo["variant"], on: "any", source: "user" },
                  ])
                }
                label="What kind of logo this is"
                disabled={uploading}
              />
              <td className="border-l border-border" />
              <RemoveCell label={name(file)} disabled={uploading} onRemove={() => onRemove(file)} />
            </tr>
          ))}
        <AddRow count={brand.files.logos.length} busy={uploading} onClick={() => input.current?.click()}>
          Add logo
          <span className="text-[0.786rem] text-text-tertiary">or drop files here</span>
        </AddRow>
      </Table>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const chosen = Array.from(e.target.files ?? []);
          if (chosen.length) onUpload(chosen);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ dialog */

type Category = "website" | "colors" | "fonts" | "logos";

const CATEGORIES: { id: Category; label: string; about: string; icon: React.ReactNode }[] = [
  {
    id: "website",
    label: "Website",
    about: "Who the videos are for, and where to read their brand from.",
    icon: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M3.5 12h17M12 3.5c2.4 2.5 3.5 5.3 3.5 8.500s-1.1 6-3.5 8.500c-2.4-2.5-3.5-5.3-3.5-8.500s1.1-6 3.5-8.500z" />
      </>
    ),
  },
  {
    id: "colors",
    label: "Colors",
    about: "Exact values. The agent uses these rather than sampling a screenshot.",
    icon: <path d="M12 3.500s6.5 6.8 6.5 11a6.5 6.5 0 0 1-13 0c0-4.2 6.5-11 6.5-11z" />,
  },
  {
    id: "fonts",
    label: "Fonts",
    about: "A family name is enough for the agent to set type. A file is only needed for a licensed face.",
    icon: <path d="M5 7.500V5h14v2.500M12 5v14M9 19h6" />,
  },
  {
    id: "logos",
    label: "Logos",
    about: "The real files. Every video in the project gets them, and the agent never redraws a mark.",
    icon: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
        <circle cx="9" cy="10" r="1.5" />
        <path d="m4.5 17 4.5-4 3 2.5 3.5-3.5 4.5 4.5" />
      </>
    ),
  },
];

/**
 * The brand, over the project it belongs to: categories down the side, one at
 * a time beside them. Reading a website takes the dialog over and comes back.
 */
export function BrandModal({ brand, open, onClose }: { brand: BrandDetail; open: boolean; onClose: () => void }) {
  const [category, setCategory] = useState<Category>("website");
  /** The address being read, while the importer has the dialog. */
  const [reading, setReading] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setCategory("website");
    setReading(null);
    setBusy(false);
  }, [open]);

  const close = () => {
    // Fields save as they lose focus, and one that is unmounted never does.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
  };

  return (
    <Modal open={open} onClose={close} dismissible={!busy} size="wide" labelledBy="brand-dialog-title">
      {reading !== null ? (
        <ImportBrand
          projectId={brand.id}
          initialSite={reading}
          onBack={() => setReading(null)}
          onClose={close}
          onBusy={setBusy}
        />
      ) : (
        <BrandEditor brand={brand} category={category} onCategory={setCategory} onRead={setReading} onClose={close} />
      )}
    </Modal>
  );
}

function BrandEditor({
  brand,
  category,
  onCategory,
  onRead,
  onClose,
}: {
  brand: BrandDetail;
  category: Category;
  onCategory: (next: Category) => void;
  onRead: (site: string) => void;
  onClose: () => void;
}) {
  const { id } = brand;
  const { save, removeAsset } = useBrandMutations();
  const upload = useBrandUpload();
  const [uploading, setUploading] = useState(false);
  /** Files that were refused, and the pane to say so in. */
  const [failed, setFailed] = useState<{ in: Category; names: string[] } | null>(null);
  const [site, setSite] = useState(brand.site ?? "");
  // Follows what was stored: `acme.com` comes back as a full address.
  useEffect(() => setSite(brand.site ?? ""), [brand.site]);
  const patch = (fields: Partial<BrandDetail>) => save.mutate({ id, ...fields });

  const addLogos = async (files: File[]) => {
    setUploading(true);
    const missed: string[] = [];
    // Sequentially: each one re-reads and rewrites `brand.json` to register a
    // logo, and three of those racing would lose two of the three.
    for (const file of files) {
      if (!IMAGE_FILE.test(file.name)) missed.push(file.name);
      else await upload.mutateAsync({ id, dir: "logos", file }).catch(() => missed.push(file.name));
    }
    setFailed(missed.length > 0 ? { in: "logos", names: missed } : null);
    setUploading(false);
  };

  const addFontFiles = async (files: File[], room: number): Promise<BrandFontFile[]> => {
    const missed: string[] = [];
    const added: BrandFontFile[] = [];
    const known = new Set(brand.files.fonts.map((f) => f.file));
    for (const file of files) {
      if (!FONT_FILE.test(file.name) || added.length >= room) {
        missed.push(file.name);
        continue;
      }
      const next = await upload.mutateAsync({ id, dir: "fonts", file }).catch(() => null);
      // Stored under a free name, which may not be the one it came with. One
      // put in the folder by hand meanwhile is new here too, so match the stem.
      const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^\w.\- ]+/g, "_");
      const stored = next?.files.fonts.find((f) => !known.has(f.file) && f.name.startsWith(stem));
      if (!stored) {
        missed.push(file.name);
        continue;
      }
      known.add(stored.file);
      const { weight, style, variable } = readFontFilename(file.name);
      added.push({ file: stored.file, weight, style, variable });
    }
    setFailed(missed.length > 0 ? { in: "fonts", names: missed } : null);
    return added;
  };

  const counts: Record<Category, number> = {
    website: 0,
    colors: brand.colors.length,
    fonts: brand.fonts.length,
    logos: brand.logos.length,
  };
  const shown = CATEGORIES.find((c) => c.id === category)!;

  return (
    // The importer's height, so going there and back does not move the dialog.
    <div className="flex h-[min(84vh,38rem)]">
      <nav aria-label="Brand" className="flex w-48 shrink-0 flex-col border-r border-border bg-background/60 p-3">
        <div className="px-2.5 pb-3 pt-1.5">
          <h2 id="brand-dialog-title" className="text-[1.05rem] font-medium text-text-primary">
            Brand
          </h2>
          <p className="truncate text-[0.786rem] text-text-tertiary">{brand.name}</p>
        </div>
        <ul className="space-y-0.5">
          {CATEGORIES.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-current={item.id === category ? "page" : undefined}
                onClick={() => onCategory(item.id)}
                className={cx(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[0.929rem] outline-none transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-accent/40",
                  item.id === category
                    ? "bg-surface-hover text-text-primary"
                    : "text-text-secondary hover:bg-white/[0.04] hover:text-text-primary",
                )}
              >
                <svg className="size-[17px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  {item.icon}
                </svg>
                <span className="flex-1">{item.label}</span>
                {counts[item.id] > 0 && (
                  <span aria-hidden className="text-[0.786rem] text-text-tertiary">
                    {counts[item.id]}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-start gap-4 px-6 pb-4 pt-5">
          <div className="min-w-0 flex-1">
            <h3 className="text-[1.05rem] font-medium text-text-primary">{shown.label}</h3>
            <p className="mt-0.5 text-[0.857rem] leading-snug text-text-tertiary">{shown.about}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 -mt-0.5 rounded-md p-1.5 text-text-tertiary outline-none transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className={cx("min-h-0 flex-1 overflow-y-auto", category === "website" ? "flex flex-col px-6 pb-6" : "scroll-pb-12")}>
          {(save.error ?? removeAsset.error) && <p className={cx("mb-3 text-[0.857rem] text-danger", category !== "website" && "px-6")}>{(save.error ?? removeAsset.error)?.message}</p>}

          {category === "website" && (
            <>
              <label className="block">
                <span className="text-[0.857rem] text-text-secondary">Address</span>
                <span className="mt-1.5 flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <Input
                      value={site}
                      onChange={(e) => setSite(e.target.value)}
                      onBlur={() => site.trim() !== (brand.site ?? "") && patch({ site: site.trim() })}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      placeholder="acme.com"
                      spellCheck={false}
                    />
                  </span>
                  <Button variant="secondary" disabled={!site.trim()} onClick={() => onRead(site.trim())}>
                    Read brand
                  </Button>
                </span>
              </label>
              <p className="mt-1.5 text-[0.786rem] leading-snug text-text-tertiary">
                Finds the colors, fonts and logos on the page. You choose what to keep.
              </p>
              <label className="mt-5 flex min-h-24 flex-1 flex-col">
                <span className="text-[0.857rem] text-text-secondary">Description</span>
                <textarea
                  defaultValue={brand.description ?? ""}
                  // The schema's own limit: past it the save is refused.
                  maxLength={600}
                  placeholder="Purpose-built for planning and building products."
                  onBlur={(e) =>
                    e.target.value.trim() !== (brand.description ?? "") &&
                    patch({ description: e.target.value.trim() })
                  }
                  className="mt-1.5 w-full flex-1 resize-none rounded-md border border-border bg-surface p-3 text-[0.857rem] leading-relaxed text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent/60"
                />
              </label>
            </>
          )}

          {category === "colors" && (
            <ColorTable colors={brand.colors} saving={save.isPending} onSave={(colors) => patch({ colors })} />
          )}

          {category === "fonts" && (
            <>
              {failed?.in === "fonts" && (
                <p className="px-6 pb-3 text-[0.857rem] text-danger">
                  Could not add {failed.names.join(", ")}. Fonts have to be woff2, woff, otf or ttf, up to{" "}
                  {MAX_FONT_FILES} files each.
                </p>
              )}
              <FontTable
                fonts={brand.fonts}
                saving={save.isPending || removeAsset.isPending}
                onSave={(fonts) => patch({ fonts })}
                onUpload={addFontFiles}
                onRemoveFile={(file) => removeAsset.mutate({ id, file })}
              />
            </>
          )}

          {category === "logos" && (
            <>
              {failed?.in === "logos" && (
                <p className="px-6 pb-3 text-[0.857rem] text-danger">
                  Could not add {failed.names.join(", ")}. Logos have to be image files.
                </p>
              )}
              <LogoTable
                brand={brand}
                saving={save.isPending || removeAsset.isPending}
                uploading={uploading}
                onSave={(logos) => patch({ logos })}
                onUpload={(files) => void addLogos(files)}
                onRemove={(file) => removeAsset.mutate({ id, file })}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
