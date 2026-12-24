"use client";

import { Check, ChevronDown, Plus, Sparkles } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface ComboboxOption {
  id: string;
  label: string;
  /** Options with a group are listed under its heading ("Vendors", "Customers"), in the order given. */
  group?: string;
}

interface CreatableComboboxProps {
  options: ComboboxOption[];
  /** What is being picked, lower-case — used in the add row ("vendor", "GL account"). */
  noun: string;
  ariaLabel: string;
  /** id of the selected option, or "" for none. */
  value: string;
  onSelect: (id: string) => void;
  /** Called with the typed text (may be empty) when "Add new vendor" is picked. */
  /** Omit when new entries can't be created here — the add row is then hidden. */
  onAddNew?: (name: string) => void;
  /** Closed-state text shown when nothing in `options` is selected (e.g. "Multiple GLs selected"). Not a list option. */
  valueLabel?: string;
  /** When set, a row with this label clears the selection (for optional fields). */
  clearLabel?: string;
  error?: string;
  disabled?: boolean;
  placeholder?: string;
  /** "sm" (default) is the compact 32px inline-field size; "md" matches the 50px form inputs. */
  uiSize?: "sm" | "md";
  className?: string;
  /**
   * Draw the list in a layer above the page, pinned under the input. Needed
   * inside table cells and other containers that clip their content.
   */
  floating?: boolean;
  /** "suggested": the shown value is ScanTrix's suggestion, not yet saved. */
  tone?: "default" | "suggested";
  /** Tooltip on the input (e.g. why a value was suggested). */
  title?: string;
  /**
   * ScanTrix's suggestions (at most 3), listed first under "Suggested" with
   * their reason and confidence label. Only ids that are in `options` show.
   * Hidden while typing.
   */
  picks?: ComboboxPick[];
  /**
   * A name to offer on the add row before anything is typed ("Add "Tim
   * Hortons" as new vendor"): ScanTrix's suggested name for a new payee.
   * Ignored when an option already has that name.
   */
  suggestedNew?: string;
  /** A last row under the list, e.g. "Refresh the account list" when an expected account is missing. */
  footerAction?: { label: string; onClick: () => void };
  /** A second add row under the first, for a list that holds two kinds ("Add as new customer"). */
  secondAdd?: { noun: string; onAdd: (name: string) => void };
  /** A line at the top of the list that says why part of it is missing ("Customers couldn't be loaded"), with an optional action. */
  notice?: { text: string; action?: { label: string; onClick: () => void } };
}

export interface ComboboxPick {
  id: string;
  reason: string;
  /** The confidence label (ConfidenceLabel). */
  badge?: ReactNode;
}

/**
 * The add row's words: what was typed, else ScanTrix's suggested name for a
 * new entry (when nothing is picked and no option has that name yet).
 */
export function addRow(a: { typed: string; value: string; suggestedNew?: string; options: readonly ComboboxOption[]; noun: string }): { offerName: string; label: string } {
  const suggested = a.suggestedNew?.trim() ?? "";
  const offerName = !a.typed && !a.value && suggested && !a.options.some((o) => o.label?.trim().toLowerCase() === suggested.toLowerCase()) ? suggested : "";
  const label = a.typed ? `Add "${a.typed}" as new ${a.noun}` : offerName ? `Add "${offerName}" as new ${a.noun}` : `Add new ${a.noun}`;
  return { offerName, label };
}

// Type-to-filter picker (vendors, GL accounts). Replaces a native <select>
// so the list can be searched and so a name that isn't in it can go straight
// to "Add this as new <noun>" with the typed text carried over.
export function CreatableCombobox({
  options,
  noun,
  ariaLabel,
  value,
  onSelect,
  onAddNew,
  clearLabel,
  valueLabel,
  error,
  disabled,
  placeholder = `Select or type a ${noun}`,
  uiSize = "sm",
  className = "",
  floating = false,
  tone = "default",
  title,
  picks,
  suggestedNew,
  footerAction,
  secondAdd,
  notice,
}: CreatableComboboxProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [anchor, setAnchor] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const selected = options.find((o) => o.id === value) || null;
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  const matches = useMemo(
    () => (lower ? options.filter((o) => o.label?.toLowerCase().includes(lower)) : options),
    [options, lower],
  );
  const exactMatch = options.some((o) => o.label?.trim().toLowerCase() === lower);

  // Suggested rows come first, while nothing is typed.
  const pickRows = useMemo(() => {
    if (trimmed || !picks?.length) return [];
    const byId = new Map(options.map((o) => [o.id, o]));
    return picks.flatMap((p) => {
      const option = byId.get(p.id);
      return option ? [{ ...p, label: option.label }] : [];
    });
  }, [picks, options, trimmed]);

  // The add rows come first (one, or two with secondAdd); vendor rows follow.
  const showAddRow = !!onAddNew && (!trimmed || !exactMatch);
  const addCount = showAddRow ? (secondAdd ? 2 : 1) : 0;
  const showClearRow = !!clearLabel && !!value && !trimmed;
  const leadCount = addCount + (showClearRow ? 1 : 0) + pickRows.length;
  const clearIndex = addCount;
  const pickStart = addCount + (showClearRow ? 1 : 0);
  const { offerName, label: addLabel } = addRow({ typed: trimmed, value, suggestedNew, options, noun });
  const secondAddLabel = secondAdd ? addRow({ typed: trimmed, value, suggestedNew, options, noun: secondAdd.noun }).label : "";
  const rowCount = leadCount + matches.length;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !listRef.current?.contains(target)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // A suggestion is the likelier choice, so Enter takes it rather than "Add new".
  const firstActive = pickRows.length > 0 ? pickStart : 0;
  useEffect(() => {
    setActive(firstActive);
  }, [query, open, firstActive]);

  // Floating list: placed when it opens, then follows the input while the
  // page or a table scrolls.
  const place = () => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    // 280: "Add "Saurabh Kalpasi" as new customer" was cut off at 240 (23 Dec).
    const width = Math.min(Math.max(r.width, 280), window.innerWidth - 16);
    // Kept on screen: a field on the right of a phone screen would push it off the edge.
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    // Open upward when the list (max 224px) would run off the bottom of the screen.
    const below = window.innerHeight - r.bottom;
    setAnchor(below < 240 && r.top > below ? { bottom: window.innerHeight - r.top + 4, left, width } : { top: r.bottom + 4, left, width });
  };
  const openList = () => {
    if (floating) place();
    setOpen(true);
  };
  useEffect(() => {
    if (!floating || !open) return;
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [floating, open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const pick = (index: number) => {
    if (showAddRow && index === 0) {
      const name = trimmed || offerName;
      close();
      onAddNew?.(name);
      return;
    }
    if (showAddRow && secondAdd && index === 1) {
      const name = trimmed || offerName;
      close();
      secondAdd.onAdd(name);
      return;
    }
    if (showClearRow && index === clearIndex) {
      close();
      onSelect("");
      return;
    }
    if (index >= pickStart && index < pickStart + pickRows.length) {
      close();
      onSelect(pickRows[index - pickStart].id);
      return;
    }
    const option = matches[index - leadCount];
    if (!option) return;
    close();
    onSelect(option.id);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) openList();
      else setActive((a) => Math.min(a + 1, rowCount - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      if (open && rowCount > 0) {
        e.preventDefault();
        pick(active);
      }
    } else if (e.key === "Escape") {
      close();
    }
  };

  // Rows pick up hover on onMouseMove with real movement, not onMouseEnter: a list
  // scrolling under a still pointer (goToField's smooth scroll) fires mouseenter
  // and stole the active row from "Add …" before Enter (#22 at 390px).
  return (
    <div ref={rootRef} className={`relative w-full ${className}`}>
      <div className="relative">
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          title={title}
          disabled={disabled}
          // Closed: show the chosen vendor. Open: show what's being typed.
          value={open ? query : selected?.label || valueLabel || ""}
          placeholder={selected && open ? selected.label : placeholder}
          onFocus={openList}
          // Focus stays on the input after a pick or Escape, so a second click must open it too.
          onClick={() => {
            if (!open) openList();
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) openList();
          }}
          onKeyDown={onKeyDown}
          className={`${
            uiSize === "md"
              ? "h-[50px] pl-[var(--space-md)] pr-10 text-body"
              : "h-8 pl-[var(--space-sm)] pr-7 text-caption"
          } w-full truncate rounded-md border font-semibold placeholder:font-normal placeholder:text-content-secondary focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60 ${
            error
              ? "border-status-danger-border bg-status-danger-bg text-content-primary"
              : tone === "suggested"
                ? "border-dashed border-accent/60 bg-accent/5 text-content-primary"
                : "border-border bg-surface text-content-primary"
          }`}
        />
        <ChevronDown
          size={uiSize === "md" ? 16 : 12}
          strokeWidth={2}
          className={`pointer-events-none absolute ${uiSize === "md" ? "right-4" : "right-2.5"} top-1/2 -translate-y-1/2 text-content-secondary transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </div>

      {open && (!floating || anchor) && maybePortal(
        <ul
          ref={listRef}
          role="listbox"
          style={floating && anchor ? { position: "fixed", top: anchor.top, bottom: anchor.bottom, left: anchor.left, width: anchor.width } : undefined}
          className={`${floating ? "z-[60]" : "absolute left-0 right-0 z-50 mt-1"} max-h-56 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg`}
        >
          {notice && (
            <li className="border-b border-border bg-status-warning-bg px-[var(--space-sm)] py-[var(--space-xs)] text-caption text-content-primary" onMouseDown={(e) => e.preventDefault()}>
              {notice.text}
              {notice.action && (
                <button
                  type="button"
                  className="ml-1 font-semibold text-accent underline"
                  onClick={() => {
                    close();
                    notice.action?.onClick();
                  }}
                >
                  {notice.action.label}
                </button>
              )}
            </li>
          )}
          {showAddRow && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(0)}
              onMouseMove={(e) => (e.movementX || e.movementY) && setActive(0)}
              className={`flex cursor-pointer items-start gap-[var(--space-xs)] border-b border-border px-[var(--space-sm)] py-[var(--space-xs)] text-caption font-bold text-accent ${
                active === 0 ? "bg-surface-alt" : ""
              }`}
            >
              <Plus size={12} strokeWidth={2.25} className="mt-0.5 shrink-0" />
              <span className="min-w-0 break-words">{addLabel}</span>
            </li>
          )}
          {showAddRow && secondAdd && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(1)}
              onMouseMove={(e) => (e.movementX || e.movementY) && setActive(1)}
              className={`flex cursor-pointer items-start gap-[var(--space-xs)] border-b border-border px-[var(--space-sm)] py-[var(--space-xs)] text-caption font-bold text-accent ${
                active === 1 ? "bg-surface-alt" : ""
              }`}
            >
              <Plus size={12} strokeWidth={2.25} className="mt-0.5 shrink-0" />
              <span className="min-w-0 break-words">{secondAddLabel}</span>
            </li>
          )}
          {showClearRow && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(clearIndex)}
              onMouseMove={(e) => (e.movementX || e.movementY) && setActive(clearIndex)}
              className={`cursor-pointer border-b border-border px-[var(--space-sm)] py-[var(--space-xs)] text-caption italic text-content-secondary ${
                active === clearIndex ? "bg-surface-alt" : ""
              }`}
            >
              {clearLabel}
            </li>
          )}
          {pickRows.length > 0 && (
            <li role="presentation" className="flex items-center gap-[var(--space-xs)] px-[var(--space-sm)] pt-[var(--space-xs)] text-[11px] font-bold uppercase tracking-wider text-content-muted">
              <Sparkles size={11} strokeWidth={2.25} className="text-accent" />
              Suggested
            </li>
          )}
          {pickRows.map((p, i) => {
            const index = pickStart + i;
            return (
              <li
                key={`pick-${p.id}`}
                role="option"
                aria-selected={p.id === value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(index)}
                onMouseMove={(e) => (e.movementX || e.movementY) && setActive(index)}
                className={`cursor-pointer px-[var(--space-sm)] py-[var(--space-xs)] text-caption text-content-primary ${active === index ? "bg-surface-alt" : ""} ${
                  i === pickRows.length - 1 ? "border-b border-border" : ""
                }`}
              >
                <span className="flex items-center justify-between gap-[var(--space-xs)]">
                  <span className={`truncate ${p.id === value ? "font-bold" : "font-semibold"}`}>{p.label}</span>
                  {p.badge}
                </span>
                <span className="block truncate text-[11px] text-content-secondary">{p.reason}</span>
              </li>
            );
          })}
          {matches.map((option, i) => {
            const index = i + leadCount;
            const isSelected = option.id === value;
            const heading = option.group && option.group !== matches[i - 1]?.group ? option.group : null;
            return (
              <Fragment key={option.id}>
                {heading && (
                  <li role="presentation" className="px-[var(--space-sm)] pt-[var(--space-xs)] text-[11px] font-bold uppercase tracking-wider text-content-muted">
                    {heading}
                  </li>
                )}
                <li
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(index)}
                  onMouseMove={(e) => (e.movementX || e.movementY) && setActive(index)}
                  className={`flex cursor-pointer items-center justify-between gap-[var(--space-sm)] px-[var(--space-sm)] py-[var(--space-xs)] text-caption text-content-primary ${
                    active === index ? "bg-surface-alt" : ""
                  } ${isSelected ? "font-bold" : ""}`}
                >
                  <span className="truncate">{option.label}</span>
                  {isSelected && <Check size={12} strokeWidth={2.25} className="shrink-0 text-accent" />}
                </li>
              </Fragment>
            );
          })}
          {matches.length === 0 && trimmed && !showAddRow && (
            <li className="px-[var(--space-sm)] py-[var(--space-xs)] text-[11px] text-content-secondary">
              No {noun}s match &ldquo;{trimmed}&rdquo;.
            </li>
          )}
          {footerAction && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                close();
                footerAction.onClick();
              }}
              className="cursor-pointer border-t border-border px-[var(--space-sm)] py-[var(--space-xs)] text-[11px] font-semibold text-accent hover:bg-surface-alt"
            >
              {footerAction.label}
            </li>
          )}
        </ul>,
      )}
    </div>
  );

  function maybePortal(node: React.ReactNode) {
    return floating && typeof document !== "undefined" ? createPortal(node, document.body) : node;
  }
}
