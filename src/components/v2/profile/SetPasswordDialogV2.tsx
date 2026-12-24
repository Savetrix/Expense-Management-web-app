"use client";

import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Modal, PasswordInput } from "@/components/v2/ui";
import { showToast } from "@/lib/dialogManager";
import { setAccountPassword } from "@/store/auth/authApi";
import { useAppDispatch } from "@/store/hooks";

// For Google/Apple/Microsoft-only accounts: forgot-password sends them nothing
// (D-44), so this is how they add a password (e.g. to sign in from Claude).
// The password is sent as typed (no trim), like every other password field.
export function SetPasswordDialogV2({ onClose }: { onClose: () => void }) {
  const dispatch = useAppDispatch();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const close = () => {
    if (!isSaving) onClose();
  };

  const handleSave = async () => {
    if (!password) return setError("Password is required");
    if (password.length < 6) return setError("Password must be at least 6 characters");
    setError("");
    setIsSaving(true);
    const result = await dispatch(setAccountPassword({ password }));
    setIsSaving(false);
    if (setAccountPassword.fulfilled.match(result)) {
      showToast("Password set. You can now also sign in with your email and this password.", "success");
      onClose();
    } else {
      setError(typeof result.payload === "string" ? result.payload : "Could not set the password");
    }
  };

  return (
    <Modal
      open
      onClose={close}
      title="Set a password"
      widthClassName="max-w-lg"
      footer={
        <>
          <Button type="button" variant="outline" onClick={close} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave} loading={isSaving}>
            Set password
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-[var(--space-md)]"
        onSubmit={(event) => {
          event.preventDefault();
          handleSave();
        }}
      >
        <p className="text-body-sm text-content-secondary">
          Signed up with Google, Apple or Microsoft? Add a password to also sign in with your email (for example in
          Claude).
        </p>
        <PasswordInput
          label="New password"
          name="newPassword"
          autoComplete="new-password"
          value={password}
          disabled={isSaving}
          maxLength={50}
          error={error}
          onChange={(event) => setPassword(event.target.value)}
        />
      </form>
    </Modal>
  );
}
