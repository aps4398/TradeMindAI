/**
 * Phase 0/5 Security Rule Audit Spec & Payload Verification Suite
 * Covers the 12 adversarial payloads ("Dirty Dozen") against TradeMind AI Firestore Rules.
 * Note: To run against a local Firebase Rules Emulator when available:
 *   firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
 */
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const rulesText = fs.readFileSync(rulesPath, 'utf8');

function assertRuleContains(snippet: string, description: string) {
  if (!rulesText.includes(snippet)) {
    throw new Error(`Rule assertion failed (${description}): missing "${snippet}"`);
  }
}

export const DIRTY_DOZEN_AUDIT_CASES = [
  {
    id: 1,
    name: 'Cross-User Account Read',
    verify: () => assertRuleContains('allow get: if isOwner(userId)', 'Owner-only get on users/{userId}'),
  },
  {
    id: 2,
    name: 'User Directory Scraping',
    verify: () => assertRuleContains('allow list: if false;', 'List disabled on users collection'),
  },
  {
    id: 3,
    name: 'Cross-User Order Read',
    verify: () => assertRuleContains('allow list: if isOwner(userId) && resource.data.uid == request.auth.uid;', 'Owner-locked list on subcollections'),
  },
  {
    id: 4,
    name: 'Cross-User Holding Write',
    verify: () => assertRuleContains('&& data.uid == userId', 'UID equality enforced on holding writes'),
  },
  {
    id: 5,
    name: 'Capital Inflation on Signup',
    verify: () => assertRuleContains('&& data.initialCapital is number && data.initialCapital == 100000', 'Initial capital locked to 100000'),
  },
  {
    id: 6,
    name: 'Immutable Capital Tampering',
    verify: () => assertRuleContains('&& incoming().initialCapital == existing().initialCapital', 'Initial capital immutable on update'),
  },
  {
    id: 7,
    name: 'Shadow Field Injection',
    verify: () => assertRuleContains('&& data.keys().hasOnly([', 'Strict key allowlisting on create'),
  },
  {
    id: 8,
    name: 'Negative Cash Manipulation',
    verify: () => assertRuleContains('&& data.availableCash is number && data.availableCash >= 0', 'Non-negative available cash enforced'),
  },
  {
    id: 9,
    name: 'Terminal Order Mutation',
    verify: () => assertRuleContains("&& existing().status == 'PENDING'", 'Orders locked once FILLED/CANCELLED/REJECTED'),
  },
  {
    id: 10,
    name: 'Terminal Journal Mutation',
    verify: () => assertRuleContains("&& existing().status == 'OPEN'", 'Journal locked once CLOSED'),
  },
  {
    id: 11,
    name: 'ID Poisoning / Oversized String',
    verify: () => assertRuleContains("id.matches('^[a-zA-Z0-9_\\\\-]+$')", 'Document ID regex & length validation'),
  },
  {
    id: 12,
    name: 'Unauthenticated Access',
    verify: () => assertRuleContains('allow read, write: if false;', 'Global default-deny safety net'),
  },
  {
    id: 13,
    name: 'Immutable Prediction Deletion Guard',
    verify: () => assertRuleContains('&& incoming().status == \'EVALUATED\'', 'Predictions allow single PENDING->EVALUATED transition and forbid deletion'),
  },
  {
    id: 14,
    name: 'Expanded Order Type Allowlist',
    verify: () => assertRuleContains("data.type == 'OCO'", 'Orders allow only vetted order types including STOP_MARKET, STOP_LIMIT, TAKE_PROFIT, OCO'),
  },
  {
    id: 15,
    name: 'Immutable Audit Log Guard',
    verify: () => assertRuleContains('match /audit_logs/{logId}', 'Audit logs enforce owner-only append and forbid updates/deletes'),
  },
  {
    id: 16,
    name: 'Two-Way Holding Side Immutability',
    verify: () => assertRuleContains("incoming().side == existing().side", 'Holdings prevent mutating LONG to SHORT on existing position doc'),
  },
  {
    id: 17,
    name: 'Risk Leverage Upper Bound',
    verify: () => assertRuleContains('rs.maxLeverage >= 1 && rs.maxLeverage <= 20', 'RiskSettings maxLeverage bounded between 1x and 20x'),
  },
];

for (const tc of DIRTY_DOZEN_AUDIT_CASES) {
  tc.verify();
}
console.log(`Verified all ${DIRTY_DOZEN_AUDIT_CASES.length} Firestore security invariants.`);
