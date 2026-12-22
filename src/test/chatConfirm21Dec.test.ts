// 21 Dec: after "Yes" the chat repeats the exact call the person confirmed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { consentFrame, extractConsentCall, extractConsentPreview, extractConsentTicket, parsePendingCall, stripConsentFrame } from "@/lib/chatbot/confirmMarker";

describe("the confirmed call travels with the consent frame", () => {
  const call = { name: "exclude_bank_line", args: { transactionId: "abc-123" } };

  it("ticket, preview and call all come back out; the person sees none of it", () => {
    const reply = `Exclude the McDonald's line?${consentFrame("v1.r.1.mac", "Exclude McDonald's 12.00", call)}`;
    assert.equal(extractConsentTicket(reply), "v1.r.1.mac");
    assert.equal(extractConsentPreview(reply), "Exclude McDonald's 12.00");
    assert.deepEqual(extractConsentCall(reply), call);
    assert.equal(stripConsentFrame(reply), "Exclude the McDonald's line?");
  });

  it("an older frame without a call still gives its ticket and preview", () => {
    const reply = `x${consentFrame("v1.r.1.mac", "p")}`;
    assert.equal(extractConsentTicket(reply), "v1.r.1.mac");
    assert.equal(extractConsentPreview(reply), "p");
    assert.equal(extractConsentCall(reply), undefined);
  });

  it("a call sent back by the browser keeps only a sane shape", () => {
    assert.deepEqual(parsePendingCall(call), call);
    assert.equal(parsePendingCall({ name: "Exclude; drop", args: {} }), undefined);
    assert.equal(parsePendingCall({ name: "exclude_bank_line", args: [1] }), undefined);
    assert.equal(parsePendingCall("exclude_bank_line"), undefined);
  });
});
