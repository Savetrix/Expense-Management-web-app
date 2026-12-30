import { ReactNode } from "react";

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  /** Right-align numeric/amount columns, matching the Stitch tables. */
  align?: "left" | "right";
  className?: string;
  /** Fixed column width (e.g. "18%", "140px"). The table uses table-fixed
   *  layout specifically so one row's unusually long content (a raw
   *  filename, a long vendor name) can never balloon a column and push
   *  every column after it off-screen — always set this for any column
   *  that renders free-form text. Columns without a width share the
   *  remaining space evenly. */
  width?: string;
}

interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  /** Renders a leading checkbox column (dashboard's bulk-select pattern). */
  selectedKeys?: ReadonlySet<string>;
  /** false: the row's box is off, and select-all leaves the row out. */
  isRowSelectable?: (row: T) => boolean;
  /** shiftKey: the person shift-clicked, to select a range (#9, 21 Dec). */
  onToggleRow?: (row: T, shiftKey: boolean) => void;
  /** Shows a select-all box in the header. */
  onToggleAll?: (checked: boolean) => void;
  emptyState?: ReactNode;
  /** false when the caller already supplies the surrounding
   *  border/rounded/bg chrome (e.g. Invoices' shared filter-toolbar +
   *  table card) — renders just the scroll container + <table>, no
   *  duplicate border. Defaults to true (a fully self-contained card). */
  bordered?: boolean;
  /** Tailwind max-height class (e.g. "max-h-[560px]") that turns the table
   *  body into its own bounded, independently-scrolling region with a
   *  sticky header — required for any list that can grow past a screenful
   *  of rows, so the table gets its own scrollbar instead of pushing the
   *  page (and the rest of the screen's layout) down indefinitely.
   *  Omit for short, naturally-sized lists that don't need it. */
  maxHeightClassName?: string;
  /** Extra classes for a row, e.g. a light highlight for lines the app picked. */
  getRowClassName?: (row: T) => string;
  /** A minimum table width (e.g. "min-w-[1100px]"), so percentage columns keep room on a phone and the table scrolls sideways. */
  minWidthClassName?: string;
}

// Bordered header row + divided/hoverable body rows, matching the pattern
// shared by dashboard's "recent invoices" and the invoices list in the
// Stitch export. Column shape (not row shape) is generic so both screens'
// differing data can reuse the same table chrome.
export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  onRowClick,
  selectedKeys,
  isRowSelectable = () => true,
  onToggleRow,
  onToggleAll,
  emptyState,
  bordered = true,
  maxHeightClassName,
  getRowClassName,
  minWidthClassName = "",
}: DataTableProps<T>) {
  const selectable = Boolean(selectedKeys && onToggleRow);
  const tickable = selectable ? rows.filter(isRowSelectable) : [];
  const allTicked = tickable.length > 0 && tickable.every((r) => selectedKeys?.has(getRowKey(r)));
  const wrapperClassName = bordered ? "rounded-lg border border-border bg-surface" : "";

  if (rows.length === 0 && emptyState) {
    return <div className={wrapperClassName}>{emptyState}</div>;
  }

  const renderRow = (row: T, extraClassName = "") => {
    const rowKey = getRowKey(row);
    const selected = selectedKeys?.has(rowKey) ?? false;
    return (
      <tr
        key={rowKey}
        onClick={() => onRowClick?.(row)}
        // Neutral hover/selected tint (bg-surface-alt), not the mint
        // accent-bg — that stays reserved for actual success/auto
        // meaning (avatar chips, badges), not generic row state.
        className={`transition-colors ${extraClassName} ${onRowClick ? "cursor-pointer" : ""} ${
          selected ? "bg-surface-alt" : "hover:bg-surface-alt"
        }`}
      >
        {selectable && (
          // The whole cell ticks the box, so the tap area is 44px wide.
          <td
            className="px-[var(--space-md)] py-[var(--space-sm)]"
            onClick={(event) => {
              event.stopPropagation();
              if (event.target === event.currentTarget && isRowSelectable(row)) onToggleRow?.(row, event.shiftKey);
            }}
          >
            <input
              type="checkbox"
              checked={selected}
              disabled={!isRowSelectable(row)}
              aria-label="Select line"
              onChange={() => {}}
              onClick={(event) => onToggleRow?.(row, event.shiftKey)}
              className="rounded border-border-strong text-accent focus:ring-accent disabled:opacity-40"
            />
          </td>
        )}
        {columns.map((col) => (
          <td
            key={col.key}
            className={`overflow-hidden px-[var(--space-sm)] py-[var(--space-sm)] text-caption text-content-primary ${
              col.align === "right" ? "text-right" : "text-left"
            } ${col.className ?? ""}`}
          >
            {col.render(row)}
          </td>
        ))}
      </tr>
    );
  };

  return (
    <div
      className={`overflow-auto ${maxHeightClassName ?? ""} ${wrapperClassName}`}
    >
      <table className={`w-full table-fixed border-collapse text-left ${minWidthClassName}`}>
        <colgroup>
          {selectable && <col className="w-12" />}
          {columns.map((col) => (
            <col key={col.key} style={col.width ? { width: col.width } : undefined} />
          ))}
        </colgroup>
        <thead className="border-b border-border bg-page">
          <tr>
            {selectable && (
              <th
                className="sticky top-0 z-10 bg-page px-[var(--space-md)] py-[var(--space-sm)]"
                onClick={(event) => event.target === event.currentTarget && tickable.length > 0 && onToggleAll?.(!allTicked)}
              >
                {onToggleAll && tickable.length > 0 && (
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={allTicked}
                    onChange={(event) => onToggleAll(event.target.checked)}
                    className="rounded border-border-strong text-accent focus:ring-accent"
                  />
                )}
              </th>
            )}
            {columns.map((col) => (
              <th
                key={col.key}
                className={`sticky top-0 z-10 overflow-hidden bg-page px-[var(--space-sm)] py-[var(--space-sm)] text-tiny font-bold uppercase tracking-wider text-content-muted ${
                  col.align === "right" ? "text-right" : "text-left"
                }`}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => renderRow(row, getRowClassName?.(row)))}
        </tbody>
      </table>
    </div>
  );
}
