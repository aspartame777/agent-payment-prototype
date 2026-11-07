const { randomUUID } = require("node:crypto");

class PolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createPolicyEngine({ dailyLimit, perTransactionLimit, recipients, principalPolicies = {}, initialSpentByDay = {}, onSpentChange = () => {} }) {
  const spentByDay = new Map(Object.entries(initialSpentByDay));
  const defaultRecipients = recipients.map((address) => address.toLowerCase());

  function principalPolicy(principal) {
    const key = principal.toLowerCase();
    const overrides = principalPolicies[key] || {};
    return {
      dailyLimit: overrides.dailyLimit ?? dailyLimit,
      perTransactionLimit: overrides.perTransactionLimit ?? perTransactionLimit,
      recipients: new Set((overrides.recipients || defaultRecipients).map((address) => address.toLowerCase()))
    };
  }

  return {
    check({ authorization, principal, recipient, amount }) {
      const now = Date.now();
      if (!authorization || authorization.revoked) throw new PolicyError("AUTH_REVOKED", "Authorization is missing or revoked");
      if (now >= authorization.expiresAt) throw new PolicyError("AUTH_EXPIRED", "Authorization has expired");
      if (!principal || authorization.principal !== principal.toLowerCase()) throw new PolicyError("AUTH_PRINCIPAL_MISMATCH", "Authorization does not belong to this principal");
      if (amount <= 0) throw new PolicyError("INVALID_AMOUNT", "Amount must be positive");
      const config = principalPolicy(principal);
      if (amount > config.perTransactionLimit) throw new PolicyError("TX_LIMIT_EXCEEDED", "Per-transaction limit exceeded");
      if (!config.recipients.has(recipient.toLowerCase())) throw new PolicyError("RECIPIENT_NOT_ALLOWED", "Recipient is not whitelisted for this principal");
      const day = new Date().toISOString().slice(0, 10);
      const spendKey = `${principal.toLowerCase()}:${day}`;
      const spent = spentByDay.get(spendKey) || 0;
      if (spent + amount > config.dailyLimit) throw new PolicyError("DAILY_LIMIT_EXCEEDED", "Daily limit exceeded");
      let reserved = false;
      return {
        reserve() {
          if (reserved) return;
          spentByDay.set(spendKey, (spentByDay.get(spendKey) || 0) + amount);
          reserved = true;
          onSpentChange(Object.fromEntries(spentByDay));
        },
        release() {
          if (!reserved) return;
          spentByDay.set(spendKey, Math.max(0, (spentByDay.get(spendKey) || 0) - amount));
          reserved = false;
          onSpentChange(Object.fromEntries(spentByDay));
        }
      };
    },
    createAuthorization(principal, { expiresInMs = 60 * 60 * 1000 } = {}) {
      if (!principal) throw new TypeError("principal is required to create an authorization");
      return { id: randomUUID(), principal: principal.toLowerCase(), expiresAt: Date.now() + expiresInMs, revoked: false };
    },
    revoke(authorization) {
      authorization.revoked = true;
    }
  };
}

module.exports = { createPolicyEngine, PolicyError };
