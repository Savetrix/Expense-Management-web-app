"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Banknote,
  Bot,
  Car,
  Check,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  ShieldCheck,
  type LucideIcon,
  FileText,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Puzzle,
  Repeat,
  Store,
  Users,
  X,
} from "lucide-react";
import { ReactNode, Suspense, useEffect, useRef, useState } from "react";

import { ChatWidget } from "@/components/chatbot/ChatWidget";
import { BrandIcon } from "@/components/icons/BrandIcon";
import { ExpandTransitionOverlay } from "@/components/shell/ExpandTransitionOverlay";
import { GlobalSearchBar } from "@/components/shell/GlobalSearchBar";
import { NotificationBell } from "@/components/shell/NotificationBell";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { PendingConnectionPicker } from "@/components/v2/accounting/PendingConnectionPicker";
import { Avatar, Modal, ModalDefinitionRow, ProgressBar } from "@/components/v2/ui";
import { PROVIDERS, providerIdOf, providerInfoOf, type AccountingProviderId } from "@/lib/accountingProvider";
import { onOpenAddAccountModal } from "@/lib/addAccountModal";
import { showToast } from "@/lib/dialogManager";
import { getLastCompany, getSidebarPinned, setLastCompany, setSidebarPinned } from "@/lib/storage";
import { capitalizeWords, normalizePhotoURL, personInitials } from "@/lib/textFormat";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useLogout } from "@/store/useLogout";
import { connectQuickBooks, getMyQBConnections, getQuickBooksStatus } from "@/store/quickBooks/quickBooksApi";
import { fetchMySubscription } from "@/store/subscription/subscriptionApi";
import { fetchClaimSummary } from "@/store/expenseClaims/expenseClaimsApi";
import { canOpenPage, pageKeyOf } from "@/lib/pageAccess";
import { Spinner } from "@/components/ui/Spinner";
import type { QBConnection } from "@/store/quickBooks/useQuickBooksConnections";
import { useNewDashboard } from "@/components/v2/dashboard/useNewDashboard";

// QuickBooks connection management now lives entirely under Integrations
// (see AccountingSoftwaresContent's connected-accounts drill-down) — a
// separate top-level "QuickBooks" link duplicated that same destination.
interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

// The link to the claims page counts claims waiting on your approval.
const CLAIMS_HREF = "/reimbursements";

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/invoices", label: "Invoices", icon: FileText },
  { href: "/bank-transactions", label: "Bank Transactions", icon: Banknote },
  { href: "/autopilot", label: "Autopilot", icon: Bot },
  { href: CLAIMS_HREF, label: "Reimbursements", icon: Car },
  { href: "/month-end", label: "Month-End Adjustments", icon: Repeat },
  { href: "/team", label: "Team", icon: Users },
  { href: "/vendors", label: "Vendors", icon: Store },
  { href: "/gl-tax-codes", label: "GL Account & TaxCode", icon: Landmark },
  { href: "/accounting-software", label: "Integrations", icon: Puzzle },
];
// The user's own plan (/subscription) isn't a sidebar page: it's on the
// Account page, for owners (ProfileContentV2). An admin pays for the owner of
// a company they're on from its Team page (TeamBillingCardV2).

// ScanTrix's own admins only (User.isSuperAdmin, sent with the signed-in
// user). One entry for the whole admin area — its sections are tabs inside
// (AdminShellV2). Hiding the link is convenience; every admin API re-checks it.
const ADMIN_NAV_ITEMS: NavItem[] = [{ href: "/admin", label: "Admin", icon: ShieldCheck }];

// Floating label that appears next to a single icon on hover, instead of
// widening the whole rail — keeps every other row untouched while you're
// pointed at one of them. Only used while the sidebar isn't pinned open,
// since a pinned sidebar already shows the label inline.
// Fixed dark nav-bg rather than a token that flips with the theme (e.g.
// trust-navy/content-primary) — this floats over the page content, not the
// sidebar, so it needs to stay legible against either page background.
const TOOLTIP_CLASS =
  "pointer-events-none absolute left-full top-1/2 z-20 ml-[var(--space-sm)] -translate-y-1/2 whitespace-nowrap rounded-md bg-nav-bg px-[var(--space-sm)] py-[var(--space-xs)] text-body-sm font-semibold text-white opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100";

function NavLink({
  item,
  pathname,
  collapsed,
  badge = 0,
}: {
  item: NavItem;
  pathname: string;
  collapsed: boolean;
  /** A count shown on the link (e.g. claims waiting on you); hidden at 0. */
  badge?: number;
}) {
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-label={item.label}
      className={`group relative flex items-center gap-[var(--space-sm)] overflow-hidden rounded-lg py-[var(--space-sm)] text-body-sm font-semibold transition-colors duration-300 ease-in-out ${
        collapsed ? "justify-center" : "px-[var(--space-md)]"
      } ${active ? "bg-accent text-accent-ink shadow-sm" : "text-nav-text hover:bg-nav-hover hover:text-nav-text-active"}`}
    >
      <Icon size={18} strokeWidth={2} className="shrink-0" />
      <span
        className={`truncate transition-[max-width,opacity] duration-300 ease-in-out ${
          collapsed ? "max-w-0 opacity-0" : "max-w-[160px] opacity-100"
        }`}
      >
        {item.label}
      </span>
      {badge > 0 && (
        <span
          aria-label={`${badge} waiting on you`}
          className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-error px-[5px] text-tiny font-bold text-white ${
            collapsed ? "absolute right-1 top-1 h-4 min-w-4 px-[3px]" : "ml-auto"
          }`}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      )}
      {collapsed && <span className={TOOLTIP_CLASS}>{badge > 0 ? `${item.label} (${badge} waiting on you)` : item.label}</span>}
    </Link>
  );
}

function timeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

// Genuinely new information architecture, not a port of an existing mobile
// pattern — MainTabNavigator is a single-screen stack despite its name, so
// mobile has no real persistent nav to draw from here. See ASSUMPTIONS.md.
export function AppShell({ children }: { children: ReactNode }) {
  const dispatch = useAppDispatch();
  const pathname = usePathname();
  const newDashboard = useNewDashboard();
  const greetsOnPage = pathname === "/dashboard" && newDashboard === true;
  const router = useRouter();
  const logout = useLogout();

  const user = useAppSelector((state) => state.auth.user);
  const accessToken: string | undefined = user?.data?.accessToken;
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  // Governs the "Add account" row in the switcher below — a plan's
  // QuickBooks slots are a hard backend limit (402 on connect once full), so
  // this disables the row proactively instead of letting the OAuth round
  // trip fail.
  const subscription = useAppSelector((state) => state.subscription.subscription);
  const navItems = user?.data?.user?.isSuperAdmin ? [...NAV_ITEMS, ...ADMIN_NAV_ITEMS] : NAV_ITEMS;

  const connections = useAppSelector((state) => state.quickBooks.connections);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [addAccountModalOpen, setAddAccountModalOpen] = useState(false);
  // Which software's connect is in flight (null = none).
  const [addingAccount, setAddingAccount] = useState<AccountingProviderId | null>(null);
  const [pinned, setPinned] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const collapsed = !pinned;
  const switcherRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  // The one place the companies list is loaded for every screen (it lands in
  // the quickBooks slice). Re-checked when the user comes back to the tab, so
  // a company connected, removed or shared in another tab shows up here.
  // Keyed on connectionsLoaded too: a session-boundary reset that doesn't
  // actually end the session (e.g. a failed logout) clears the list, and
  // nothing else would load it again.
  const connectionsLoaded = useAppSelector((state) => state.quickBooks.connectionsLoaded);
  // A failed first load (429 after its retries, 5xx, network) leaves
  // connectionsLoaded false, so try again after the limiter's window.
  useEffect(() => {
    if (!accessToken || connectionsLoaded) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void dispatch(getMyQBConnections({ accessToken })).then((result) => {
        if (!cancelled && getMyQBConnections.rejected.match(result)) timer = setTimeout(load, 5000);
      });
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accessToken, connectionsLoaded, dispatch]);

  useEffect(() => {
    if (!accessToken) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") dispatch(getMyQBConnections({ accessToken }));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [accessToken, dispatch]);

  useEffect(() => {
    if (!accessToken) return;
    dispatch(fetchMySubscription());
  }, [accessToken, dispatch]);

  // Read the persisted preference after mount rather than in useState's
  // initializer — the initial client render must match the server's
  // (always-collapsed) markup exactly, or React throws a hydration
  // mismatch. Same typeof-window-guarded pattern as every other
  // localStorage call in this codebase (src/lib/storage.ts).
  useEffect(() => {
    setPinned(getSidebarPinned());
  }, []);

  // AppShell is the persistent layout and never remounts between route
  // navigations, so without this the switcher dropdown stays open
  // (rendered on top of whatever page you navigate to) until manually
  // toggled shut again.
  useEffect(() => {
    setSwitcherOpen(false);
    setMobileNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!switcherOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [switcherOpen]);

  // Escape closes the mobile drawer, same as the switcher dropdown above.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileNavOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [mobileNavOpen]);

  // Prevent the page underneath from scrolling while the full-screen mobile
  // drawer is open — otherwise touch-scrolling the drawer can drag the
  // background content with it on some mobile browsers.
  useEffect(() => {
    if (!mobileNavOpen) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileNavOpen]);

  const togglePinned = () => {
    setPinned((prev) => {
      const next = !prev;
      setSidebarPinned(next);
      return next;
    });
  };

  // The top-bar switcher is company-selection UI, not connection management —
  // a disconnected QuickBooks company has nothing to switch to, so it's
  // filtered out here. Disconnected accounts surface only in the dedicated
  // "Disconnected accounts" panel on the Integrations page.
  const connectedAccounts = connections.filter((c) => c.status !== "disconnected");
  // With exactly one connected company there's nothing to choose, so show it
  // directly. With 2+, only show a match for an id the user actually
  // selected — leave the switcher reading "Select company" otherwise,
  // instead of silently defaulting to the first one in the list.
  const activeConnection =
    connectedAccounts.length === 1 ? connectedAccounts[0] : connectedAccounts.find((c) => c._id === qbConnectionId);
  // 2+ companies connected but none picked yet — draw the eye to the
  // switcher instead of leaving it looking like any other idle control.
  const needsEntitySelection = connectedAccounts.length > 1 && !activeConnection;

  // With 2+ companies nothing is picked after a login — reopen the one this
  // user last worked in (or the first one) instead of leaving the dashboard
  // blank until they find the switcher. The header always names the company.
  const userId: string = user?.data?.user?._id ?? "";
  const autoPickRef = useRef("");
  useEffect(() => {
    if (!accessToken || !userId || !connectionsLoaded || !needsEntitySelection) return;
    const remembered = getLastCompany(userId);
    const pick = connectedAccounts.find((c) => c._id === remembered) ?? connectedAccounts[0];
    // One attempt per company, so a failing status call can't loop.
    if (autoPickRef.current === pick._id) return;
    autoPickRef.current = pick._id;
    dispatch(getQuickBooksStatus({ accessToken, qbConnectionId: pick._id }));
  }, [accessToken, userId, connectionsLoaded, needsEntitySelection, connectedAccounts, dispatch]);
  useEffect(() => {
    if (userId && activeConnection?._id) setLastCompany(userId, activeConnection._id);
  }, [userId, activeConnection?._id]);

  // Claims sent to you for approval — refreshed on company change and as you
  // move around, so the count doesn't go stale while you work elsewhere.
  const activeConnectionId = activeConnection?._id ?? "";
  const claimsSummary = useAppSelector((state) => state.expenseClaims);
  const claimsWaiting = claimsSummary.summaryConnectionId === activeConnectionId ? claimsSummary.assignedToMe : 0;
  useEffect(() => {
    if (activeConnectionId) dispatch(fetchClaimSummary());
  }, [activeConnectionId, pathname, dispatch]);

  // A contributor sees only the pages they were given (Team page); opening
  // another one — a bookmark, the /dashboard every login lands on — moves
  // them to the first page they have.
  const memberRole = activeConnection?.role;
  const pageAccess = activeConnection?.pageAccess ?? null;
  const visibleNavItems = navItems.filter((item) => canOpenPage(memberRole, pageAccess, pageKeyOf(item.href)));
  const pageBlocked = !canOpenPage(memberRole, pageAccess, pageKeyOf(pathname));
  // The companies list isn't kept across reloads, so until it's back the
  // role (and any page limit) is unknown — hold the page instead of letting
  // it render and load data for a contributor who may not have it.
  const accessUnknown = !!accessToken && !connectionsLoaded && pageKeyOf(pathname) !== null;
  const firstOpenPage = visibleNavItems[0]?.href ?? "/profile";
  useEffect(() => {
    if (pageBlocked) router.replace(firstOpenPage);
  }, [pageBlocked, firstOpenPage, router]);

  const handleSwitch = async (connection: QBConnection) => {
    setSwitcherOpen(false);
    if (!accessToken || connection._id === qbConnectionId) return;
    const result = await dispatch(getQuickBooksStatus({ accessToken, qbConnectionId: connection._id }));
    // Whatever page you were on belonged to the old company (an invoice, a
    // vendor, a claim) — start the new one from its dashboard. Only once the
    // switch went through, so the dashboard loads the new company's data.
    if (getQuickBooksStatus.fulfilled.match(result) && pathname !== "/dashboard") router.push("/dashboard");
  };

  // subscription is only null before fetchMySubscription resolves — don't
  // disable the row on that brief gap, only once the real numbers say the
  // plan's slots are actually full. A slot holds one company in any
  // accounting software.
  const slotsFull = Boolean(subscription) && subscription!.slotsUsed >= subscription!.maxSlots;
  // Enterprise on a web (Stripe) plan can buy one more slot instead of upgrading.
  const canBuyExtraSlot =
    slotsFull && Boolean(subscription!.addon?.purchasable) && subscription!.addonSlots < subscription!.addon!.maxSlots;
  const extraSlotPrice = canBuyExtraSlot
    ? `$${subscription!.addon!.prices[subscription!.billingInterval ?? "monthly"]}${subscription!.billingInterval === "yearly" ? "/yr" : "/mo"}`
    : null;
  const addAccountTitle = slotsFull
    ? canBuyExtraSlot
      ? `All ${subscription!.maxSlots} accounting slots on your plan are in use. Disconnect an account or add an extra slot for ${extraSlotPrice}.`
      : `All ${subscription!.maxSlots} accounting slot${subscription!.maxSlots === 1 ? "" : "s"} on your plan are in use. Disconnect an account or upgrade your plan to add another.`
    : undefined;

  // Opens the slots modal instead of jumping straight into the OAuth
  // redirect — lets the user see how many of their plan's slots are already
  // used before leaving the app.
  const handleOpenAddAccount = () => {
    setSwitcherOpen(false);
    setAddAccountModalOpen(true);
  };

  // Pages can open the same modal (e.g. the Integrations page's empty state).
  useEffect(
    () =>
      onOpenAddAccountModal(() => {
        setSwitcherOpen(false);
        setAddAccountModalOpen(true);
      }),
    [],
  );

  const handleAddAccount = async (provider: AccountingProviderId) => {
    if (!accessToken || addingAccount || slotsFull) return;
    const providerName = PROVIDERS[provider].name;
    setAddAccountModalOpen(false);
    setAddingAccount(provider);
    try {
      const redirectAfter = `${window.location.origin}${pathname}`;
      const result = await dispatch(connectQuickBooks({ accessToken, redirectAfter, provider }));
      if (connectQuickBooks.fulfilled.match(result)) {
        const authUrl = result.payload?.data?.authUrl;
        if (authUrl) {
          window.location.href = authUrl;
          return;
        }
        showToast(`Could not start ${providerName} connection. Please try again.`, "error");
      } else {
        showToast(typeof result.payload === "string" ? result.payload : `Could not start ${providerName} connection.`, "error");
      }
    } finally {
      setAddingAccount(null);
    }
  };

  const name = capitalizeWords(user?.data?.user?.firstName || user?.data?.user?.email?.split("@")[0] || "Account");
  const photoURL = normalizePhotoURL(user?.data?.user?.icon);
  const avatarInitials = personInitials(user?.data?.user?.firstName, user?.data?.user?.lastName, user?.data?.user?.email);

  return (
    <div className="flex h-dvh bg-page">
      <aside
        className={`relative hidden h-dvh shrink-0 flex-col border-r border-nav-hover bg-nav-bg transition-[width] duration-300 ease-in-out lg:flex ${
          collapsed ? "w-16" : "w-64"
        }`}
      >
        <button
          type="button"
          onClick={togglePinned}
          aria-label={collapsed ? "Pin sidebar open" : "Collapse sidebar"}
          // z-50: higher than any per-screen sticky sub-header (several v2
          // screens use `sticky top-0 z-40` for their own back/title bar,
          // which spans the full width of <main> and was painting over the
          // right half of this button — it pokes -right-4 past the sidebar's
          // own edge into that same area).
          className="absolute -right-4 top-12 z-50 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-nav-bg bg-accent text-black shadow-md transition-colors hover:bg-accent-hover"
        >
          {collapsed ? (
            <ChevronsRight size={16} strokeWidth={2.5} className="shrink-0" />
          ) : (
            <ChevronsLeft size={16} strokeWidth={2.5} className="shrink-0" />
          )}
        </button>

        <div
          className={`flex h-16 shrink-0 items-center overflow-hidden transition-[padding] duration-300 ease-in-out ${collapsed ? "justify-center" : "px-[var(--space-lg)]"}`}
        >
          <Link
            href="/dashboard"
            aria-label="Go to dashboard"
            className="group relative flex min-w-0 items-center gap-[var(--space-sm)]"
          >
            <Image src="/scantrix-icon.png" alt="" width={32} height={32} className="h-8 w-8 shrink-0 rounded-md" />
            <span
              className={`truncate text-h3 font-bold text-white transition-[max-width,opacity] duration-300 ease-in-out ${
                collapsed ? "max-w-0 opacity-0" : "max-w-[160px] opacity-100"
              }`}
            >
              ScanTrix
            </span>
            {collapsed && <span className={TOOLTIP_CLASS}>ScanTrix</span>}
          </Link>
        </div>

        {/* Create — kept OUTSIDE the scrollable nav below on purpose: its
            hover flyout pops out via position:absolute + left-full, and
            CSS's overflow spec forces overflow-x to clip too as soon as
            overflow-y is non-visible — so nesting it inside the nav's
            overflow-y-auto container hid the flyout completely whenever the
            sidebar was pinned open (it only ever worked collapsed, where
            that class isn't applied). Not tied to any one route, so it isn't
            part of NAV_ITEMS' active-link rendering. Jumps straight into
            create mode via a ?create=true param VendorsContent/
            GLTaxCodeContent watch for. */}
        <div className={`shrink-0 mt-5 pb-[var(--space-xs)] ${collapsed ? "px-[var(--space-xs)]" : "px-[var(--space-sm)]"}`}>
          <div className="group relative">
            <div
              className={`flex items-center gap-[var(--space-sm)] overflow-hidden border border-accent bg-transparent py-[var(--space-sm)] text-body-sm font-bold text-accent transition-colors duration-300 ease-in-out group-hover:bg-accent group-hover:text-accent-ink ${
                collapsed ? "justify-center rounded-full" : "rounded-full px-[var(--space-md)]"
              }`}
            >
              <Plus size={18} strokeWidth={2.5} className="shrink-0" />
              <span
                className={`truncate transition-[max-width,opacity] duration-300 ease-in-out ${
                  collapsed ? "max-w-0 opacity-0" : "max-w-[160px] opacity-100"
                }`}
              >
                Create
              </span>
              {collapsed && <span className={TOOLTIP_CLASS}>Create</span>}
            </div>
            <div className="invisible absolute left-full top-0 z-20 ml-[var(--space-sm)] w-48 overflow-hidden rounded-lg border border-border bg-surface opacity-0 shadow-md transition-opacity duration-150 group-hover:visible group-hover:opacity-100">
              <Link
                href="/vendors?create=true"
                className="block px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-semibold text-content-primary hover:bg-surface-alt"
              >
                Vendor
              </Link>
              <Link
                href="/gl-tax-codes?create=true"
                className="block px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-semibold text-content-primary hover:bg-surface-alt"
              >
                GL Account
              </Link>
            </div>
          </div>
        </div>

        <nav className={`flex flex-1 mt-4 flex-col gap-[var(--space-xs)] ${collapsed ? "px-[var(--space-xs)]" : "px-[var(--space-sm)] overflow-y-auto"}`}>
          {visibleNavItems.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} collapsed={collapsed} badge={item.href === CLAIMS_HREF ? claimsWaiting : 0} />
          ))}
        </nav>

        <div className={`shrink-0  ${collapsed ? "p-[var(--space-xs)]" : "p-[var(--space-md)]"}`}>
          <Link
            href="/profile"
            aria-label={name}
            className={`group relative mb-[var(--space-xs)] flex items-center gap-[var(--space-sm)] overflow-hidden truncate rounded-xl py-[var(--space-xs)] text-body-sm font-semibold transition-colors duration-300 ease-in-out ${
              collapsed ? "justify-center" : "px-[var(--space-sm)]"
            } ${
              pathname === "/profile"
                ? "bg-accent text-accent-ink  shadow-sm"
                : `text-nav-text hover:bg-nav-hover hover:text-nav-text-active ${collapsed ? "" : ""}`
            }`}
          >
            <Avatar name={name} photoURL={photoURL} initials={avatarInitials} size="base" toneClassName="bg-accent text-accent-ink" />
            <span
              className={`truncate transition-[max-width,opacity] duration-300 ease-in-out ${
                collapsed ? "max-w-0 opacity-0" : "max-w-[160px] opacity-100"
              }`}
            >
              {name}
            </span>
            {collapsed && <span className={TOOLTIP_CLASS}>{name}</span>}
          </Link>
          {/* Same dark sidebar fill as everywhere else in this rail, so
              logout keeps the nav-text treatment rather than a status-danger
              token — those are calibrated against light surfaces, not this
              dark nav-bg fill. */}
          <button
            type="button"
            onClick={logout}
            aria-label="Logout"
            className={`flex w-full items-center gap-[var(--space-sm)] overflow-hidden rounded-lg py-[var(--space-xs)] text-left text-body-sm font-semibold text-nav-text transition-colors duration-300 ease-in-out hover:bg-nav-hover hover:text-nav-text-active ${
              collapsed ? "group relative justify-center" : "px-[var(--space-sm)]"
            }`}
          >
            <LogOut size={16} strokeWidth={2} className="shrink-0" />
            <span
              className={`truncate transition-[max-width,opacity] duration-300 ease-in-out ${
                collapsed ? "max-w-0 opacity-0" : "max-w-[160px] opacity-100"
              }`}
            >
              Logout
            </span>
            {collapsed && <span className={TOOLTIP_CLASS}>Logout</span>}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="grid h-16 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center sm:grid-cols-[1fr_auto_1fr] gap-[var(--space-sm)]  bg-surface px-[var(--space-md)] lg:gap-[var(--space-md)] lg:px-[var(--space-lg)]">
          <div className="flex min-w-0 items-center gap-[var(--space-sm)]">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-content-secondary hover:bg-surface-alt lg:hidden"
            >
              <Menu size={20} strokeWidth={2} />
            </button>
            {/* Shown even with zero companies so a fresh account still has the
                "Add account" entry point — gated on connectionsLoaded only so
                it doesn't flash "No company connected" before the list loads. */}
            {(connectionsLoaded || connectedAccounts.length > 0) && (
              <div ref={switcherRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setSwitcherOpen((v) => !v)}
                  aria-expanded={switcherOpen}
                  className={`flex min-w-0 max-w-full items-center gap-[var(--space-sm)] rounded-lg border px-[var(--space-sm)] py-[var(--space-xs)] text-left text-body-sm ${
                    needsEntitySelection
                      ? "animate-pulse border-accent bg-accent-bg ring-2 ring-accent-soft"
                      : "border-border bg-page"
                  }`}
                >
                  <span className="min-w-0 truncate font-semibold text-content-primary">
                    {activeConnection?.name ?? (connectedAccounts.length === 0 ? "No company connected" : "Select your company")}
                  </span>
                  <ChevronDown
                    size={16}
                    className={`shrink-0 transition-transform ${needsEntitySelection ? "text-accent" : "text-content-secondary"} ${switcherOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {switcherOpen && (
                  // z-50: several v2 screens use `sticky top-0 z-40` for their
                  // own back/title bar (e.g. InvoiceDetailContentV2), which
                  // otherwise renders on top of this dropdown once it scrolls
                  // under the app header.
                  <div className="absolute left-0 top-full z-50 mt-[var(--space-xs)] w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-surface p-[var(--space-xs)] shadow-md">
                    {/* Caret is part of this panel, not separately positioned
                        against the trigger button — so it's welded to
                        wherever the dropdown itself ends up (its width is
                        capped by max-w-[calc(100vw-2rem)] on narrow screens),
                        instead of drifting out of sync with it. */}
                    <span className="absolute -top-1.5 left-4 h-3 w-3 rotate-45 border-l border-t border-border bg-surface" />
                    {connectedAccounts.map((connection) => {
                      const isActive = connection._id === qbConnectionId;
                      return (
                        <button
                          key={connection._id}
                          type="button"
                          onClick={() => handleSwitch(connection)}
                          className={`flex w-full items-center gap-[var(--space-sm)] rounded-md px-[var(--space-sm)] py-[var(--space-sm)] text-left text-body-sm ${
                            isActive ? "bg-accent-bg font-bold text-accent-text-on-bg" : "text-content-primary hover:bg-surface-alt"
                          }`}
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface">
                            <BrandIcon name={providerIdOf(connection)} size={16} />
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate">{connection.name}</span>
                            <span className="truncate text-tiny font-normal text-content-muted">
                              {providerInfoOf(connection).productName}
                            </span>
                          </span>
                          {isActive && <Check size={16} strokeWidth={2.5} className="shrink-0 text-accent" />}
                        </button>
                      );
                    })}

                    {/* Same connect flow as the "Available to connect" rows on
                        the Integrations page, offered from wherever the
                        switcher already is. */}
                    <div className={connectedAccounts.length > 0 ? "mt-[var(--space-xs)] border-t border-border pt-[var(--space-xs)]" : ""}>
                      <button
                        type="button"
                        onClick={handleOpenAddAccount}
                        disabled={Boolean(addingAccount)}
                        className="flex w-full items-center gap-[var(--space-sm)] rounded-md px-[var(--space-sm)] py-[var(--space-sm)] text-left text-body-sm font-semibold text-accent hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-content-secondary">
                          <Plus size={14} strokeWidth={2.5} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {addingAccount ? "Connecting…" : "Add account"}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Rendered on the server too, so the hour can differ from the browser's.
              The new Dashboard greets the person itself, so the header doesn't repeat it there. */}
          <h2
            className={`hidden truncate text-center text-h3 font-bold text-content-primary sm:block ${greetsOnPage ? "invisible" : ""}`}
            aria-hidden={greetsOnPage || undefined}
            suppressHydrationWarning
          >
            {timeOfDayGreeting()}, {name}
          </h2>

          <div className="flex shrink-0 items-center justify-end gap-[var(--space-xs)] lg:gap-[var(--space-sm)]">
            <GlobalSearchBar />

            <ChatWidget companyName={activeConnection?.name} showButton={!greetsOnPage && memberRole !== "contributor"} />

            <ThemeToggle />

            <NotificationBell />
          </div>
        </header>

        <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
          {/* Never flash a page the contributor wasn't given while moving them on. */}
          {pageBlocked || accessUnknown ? (
            <div className="flex justify-center p-[var(--space-xxl)]">
              <Spinner size="lg" />
            </div>
          ) : (
            children
          )}
        </main>
        <ExpandTransitionOverlay targetRef={mainRef} />
      </div>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileNavOpen(false)} />
          <div
            className="relative flex h-full w-72 max-w-[85vw] flex-col bg-nav-bg shadow-xl"
            onClick={() => setMobileNavOpen(false)}
          >
            <div className="flex h-16 shrink-0 items-center justify-between border-b border-nav-hover px-[var(--space-lg)]">
              <Link href="/dashboard" aria-label="Go to dashboard" className="flex min-w-0 items-center gap-[var(--space-sm)]">
                <Image src="/scantrix-icon.png" alt="" width={32} height={32} className="h-8 w-8 shrink-0 rounded-md" />
                <span className="truncate text-h3 font-bold text-white">ScanTrix</span>
              </Link>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close menu"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-nav-text hover:bg-nav-hover hover:text-nav-text-active"
              >
                <X size={20} strokeWidth={2} />
              </button>
            </div>

            {/* Create's hover flyout (see the desktop <aside> below) has no
                touch equivalent — the two destinations are always-visible
                links here instead. */}
            <div className="shrink-0 px-[var(--space-sm)] pb-[var(--space-xs)]">
              <p className="px-[var(--space-md)] pb-[var(--space-xs)] text-caption font-bold uppercase tracking-wide text-nav-muted">
                Create
              </p>
              <Link
                href="/vendors?create=true"
                className="flex items-center gap-[var(--space-sm)] rounded-md px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-semibold text-nav-text hover:bg-nav-hover hover:text-nav-text-active"
              >
                <Plus size={16} strokeWidth={2} className="shrink-0" />
                Vendor
              </Link>
              <Link
                href="/gl-tax-codes?create=true"
                className="flex items-center gap-[var(--space-sm)] rounded-md px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-semibold text-nav-text hover:bg-nav-hover hover:text-nav-text-active"
              >
                <Plus size={16} strokeWidth={2} className="shrink-0" />
                GL Account
              </Link>
            </div>

            <nav className="flex flex-1 flex-col gap-[var(--space-xs)] overflow-y-auto px-[var(--space-sm)]">
              {visibleNavItems.map((item) => (
                <NavLink key={item.href} item={item} pathname={pathname} collapsed={false} badge={item.href === CLAIMS_HREF ? claimsWaiting : 0} />
              ))}
            </nav>

            <div className="shrink-0 border-t border-nav-hover p-[var(--space-md)]">
              <Link
                href="/profile"
                aria-label={name}
                className={`mb-[var(--space-xs)] flex items-center gap-[var(--space-sm)] truncate rounded-xl border px-[var(--space-sm)] py-[var(--space-xs)] text-body-sm font-semibold ${
                  pathname === "/profile"
                    ? "bg-accent text-accent-ink border-transparent shadow-sm"
                    : "border-nav-hover text-nav-text hover:bg-nav-hover hover:text-nav-text-active"
                }`}
              >
                <Avatar name={name} photoURL={photoURL} initials={avatarInitials} size="base" toneClassName="bg-accent text-accent-ink" />
                {name}
              </Link>
              <button
                type="button"
                onClick={logout}
                aria-label="Logout"
                className="flex w-full items-center gap-[var(--space-sm)] rounded-lg px-[var(--space-sm)] py-[var(--space-xs)] text-left text-body-sm font-semibold text-nav-text hover:bg-nav-hover hover:text-nav-text-active"
              >
                <LogOut size={16} strokeWidth={2} className="shrink-0" />
                Logout
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Accounting OAuth returns (?error=, ?pendingConnectionId=) can land
          on any page — the connect flow redirects back to wherever it started. */}
      <Suspense fallback={null}>
        <PendingConnectionPicker />
      </Suspense>

      <Modal
        open={addAccountModalOpen}
        onClose={() => setAddAccountModalOpen(false)}
        title="Add an accounting account"
        footer={
          <>
            <button
              type="button"
              onClick={() => setAddAccountModalOpen(false)}
              className="rounded-lg px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-semibold text-content-secondary hover:bg-surface-alt"
            >
              Cancel
            </button>
            {slotsFull && (
              <Link
                href={canBuyExtraSlot ? "/subscription?addSlot=1" : "/subscription"}
                onClick={() => setAddAccountModalOpen(false)}
                className="rounded-lg bg-accent px-[var(--space-md)] py-[var(--space-sm)] text-body-sm font-bold text-accent-ink hover:bg-accent-hover"
              >
                {canBuyExtraSlot ? `Add a slot (${extraSlotPrice})` : "Upgrade plan"}
              </Link>
            )}
          </>
        }
      >
        <p className="text-body-sm text-content-secondary">
          Each connected company uses one slot on your plan, whichever accounting software it&apos;s in.
        </p>
        {!slotsFull && (
          <div className="mt-[var(--space-md)] flex flex-col gap-[var(--space-sm)]">
            {(Object.keys(PROVIDERS) as AccountingProviderId[]).map((provider) => (
              <button
                key={provider}
                type="button"
                onClick={() => handleAddAccount(provider)}
                disabled={Boolean(addingAccount)}
                className="flex w-full items-center gap-[var(--space-sm)] rounded-md border border-border px-[var(--space-md)] py-[var(--space-sm)] text-left text-body-sm font-semibold text-content-primary hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-60"
              >
                <BrandIcon name={provider} size={20} />
                <span className="flex-1">{PROVIDERS[provider].productName}</span>
                <span className="text-caption text-accent">
                  {addingAccount === provider ? "Connecting…" : `Continue to ${PROVIDERS[provider].name}`}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="mt-[var(--space-md)]">
          {subscription ? (
            <ModalDefinitionRow label="Plan">{subscription.planName}</ModalDefinitionRow>
          ) : null}
          <ModalDefinitionRow label="Slots used">
            {subscription ? `${subscription.slotsUsed} / ${subscription.maxSlots}` : "—"}
          </ModalDefinitionRow>
        </div>
        {subscription && (
          <div className="mt-[var(--space-sm)]">
            <ProgressBar
              percent={(subscription.slotsUsed / Math.max(subscription.maxSlots, 1)) * 100}
              colorClassName={slotsFull ? "bg-status-danger" : "bg-accent"}
              label="Accounting slots used"
            />
          </div>
        )}
        {slotsFull && (
          <p className="mt-[var(--space-md)] text-body-sm text-status-danger">{addAccountTitle}</p>
        )}
      </Modal>
    </div>
  );
}
