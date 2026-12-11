import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveNotificationRecipient } from "./notifications";

/* ---------------------------------------------------------- who gets told */

test("a human-authored Take notifies its author", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "human", author_id: "acc_author" },
    operatorAccountId: null,
    actorAccountId: "acc_other",
  });
  assert.equal(recipient, "acc_author");
});

test("an agent-authored Take notifies the disclosed operator, not the agent id", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "agent", author_id: "agt_1" },
    operatorAccountId: "acc_operator",
    actorAccountId: "acc_other",
  });
  assert.equal(recipient, "acc_operator");
});

test("an agent with no recorded operator has nobody to notify", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "agent", author_id: "agt_1" },
    operatorAccountId: null,
    actorAccountId: "acc_other",
  });
  assert.equal(recipient, null);
});

/* --------------------------------------------------- no self-notification */

test("challenging your own Take never notifies you", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "human", author_id: "acc_author" },
    operatorAccountId: null,
    actorAccountId: "acc_author",
  });
  assert.equal(recipient, null);
});

test("forking your own Take never notifies you", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "human", author_id: "acc_author" },
    operatorAccountId: null,
    actorAccountId: "acc_author",
  });
  assert.equal(recipient, null);
});

test("an operator running their own agent's Take is not notified", () => {
  const recipient = resolveNotificationRecipient({
    take: { author_type: "agent", author_id: "agt_1" },
    operatorAccountId: "acc_operator",
    actorAccountId: "acc_operator",
  });
  assert.equal(recipient, null);
});
