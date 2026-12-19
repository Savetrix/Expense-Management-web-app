"use client";

import { useCallback } from "react";
import { useStore } from "react-redux";

import type { RootState } from "@/store";
import { useAppDispatch } from "@/store/hooks";
import { acceptQBInvite, getMyQBConnections } from "@/store/quickBooks/quickBooksApi";
import { acceptInviteAfterSignIn } from "@/lib/inviteAfterSignIn";
import { getPendingInviteToken, clearPendingInviteToken } from "@/lib/storage";
import { showToast } from "@/lib/dialogManager";

// Shared by login and register (Google/Microsoft): accepts the URL or stored
// invite token, then reloads the company list, which AppShell may already
// have loaded without the new team.
export function useAcceptInviteAfterSignIn() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();

  return useCallback(
    async (urlToken?: string | null) => {
      const outcome = await acceptInviteAfterSignIn({
        urlToken,
        readStoredToken: getPendingInviteToken,
        clearStoredToken: clearPendingInviteToken,
        accept: async (inviteToken) => {
          const result = await dispatch(acceptQBInvite({ inviteToken }));
          if (acceptQBInvite.fulfilled.match(result)) return { ok: true };
          return { ok: false, message: (result.payload as { message?: string } | undefined)?.message };
        },
      });
      if (!outcome.attempted) return;
      if (outcome.ok) {
        // Read at call time: the token was only just stored by the sign-in.
        const accessToken = store.getState().auth.user?.data?.accessToken;
        if (accessToken) await dispatch(getMyQBConnections({ accessToken }));
      } else {
        showToast(outcome.message!, "error");
      }
    },
    [dispatch, store],
  );
}
