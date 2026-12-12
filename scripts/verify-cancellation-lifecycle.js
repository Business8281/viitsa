/**
 * Automated Verification Suite: Subscription Cancellation Lifecycle & Dashboard Access
 *
 * Verifies:
 * 1. Remaining days and completed days calculation logic.
 * 2. Uninterrupted dashboard access for remaining days when a plan (test or real) is cancelled mid-cycle.
 * 3. Graceful expiration and redirection only after remaining days reach 0.
 * 4. Solo, Clinic, Multispecialty, and Test plan support end-to-end.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

console.log('================================================================');
console.log('🔄 SUBSCRIPTION CANCELLATION LIFECYCLE & ACCESS VERIFICATION');
console.log('================================================================\n');

let passedTests = 0;
let totalTests = 0;

function runTest(name, fn) {
  totalTests++;
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${err.message}`);
    if (err.stack) {
      console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    }
  }
}

// Replicate pure period calculation from subscriptionLifecycle.ts for deterministic unit testing
function parseDateArg(val) {
  if (!val) return new Date(NaN);
  if (val instanceof Date) return val;
  if (typeof val.toDate === 'function') return val.toDate();
  if (typeof val === 'number') return new Date(val);
  return new Date(val);
}

function calculateSubscriptionPeriod(clinic, user, customNow) {
  const now = customNow || new Date();
  const subStatus = clinic?.subscription_status || user?.clinic_subscription_status;
  const isCancelled = subStatus === 'cancelled' || Boolean(clinic?.cancel_at_period_end);
  const cycle = (clinic?.subscription_billing_cycle || clinic?.billing_cycle || user?.subscription_billing_cycle || 'monthly').toLowerCase();
  const defaultDurationDays = cycle === 'annual' ? 365 : 30;

  const hasSubHistory = Boolean(
    clinic?.subscription_activated_at ||
    clinic?.subscription_period_end ||
    clinic?.cancel_effective_date ||
    clinic?.trial_ends_at ||
    clinic?.subscription_cancelled_at ||
    clinic?.last_payment_id ||
    subStatus === 'active' ||
    subStatus === 'free_plan' ||
    subStatus === 'trial' ||
    subStatus === 'cancelled'
  );

  let endDate = null;
  let startDate = null;

  try {
    if (clinic?.subscription_period_end) {
      const parsed = parseDateArg(clinic.subscription_period_end);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }
    if (!endDate && clinic?.cancel_effective_date) {
      const parsed = parseDateArg(clinic.cancel_effective_date);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }
    if (!endDate && subStatus === 'trial' && clinic?.trial_ends_at) {
      const parsed = parseDateArg(clinic.trial_ends_at);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }
    if (!endDate && clinic?.subscription_activated_at) {
      const actDate = parseDateArg(clinic.subscription_activated_at);
      if (!isNaN(actDate.getTime())) {
        endDate = new Date(actDate.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
      }
    }
    if (!endDate && clinic?.subscription_cancelled_at) {
      const cancDate = parseDateArg(clinic.subscription_cancelled_at);
      if (!isNaN(cancDate.getTime())) {
        endDate = new Date(cancDate.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
      }
    }

    if (clinic?.subscription_activated_at) {
      const actDate = parseDateArg(clinic.subscription_activated_at);
      if (!isNaN(actDate.getTime())) startDate = actDate;
    }
    if (!startDate && clinic?.trial_started_at) {
      const trStart = parseDateArg(clinic.trial_started_at);
      if (!isNaN(trStart.getTime())) startDate = trStart;
    }
    if (!startDate && clinic?.created_at) {
      const crDate = parseDateArg(clinic.created_at);
      if (!isNaN(crDate.getTime())) startDate = crDate;
    }
  } catch {}

  if (!hasSubHistory && !endDate) {
    const fallbackDate = new Date(now.getTime());
    return {
      date: fallbackDate,
      totalDays: 0,
      daysCompleted: 0,
      daysRemaining: 0,
      isPeriodActive: false,
      isCancelled: false,
      hasActiveAccess: false
    };
  }

  if (!endDate || isNaN(endDate.getTime())) {
    endDate = new Date(now.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  if (endDate.getTime() < now.getTime() && subStatus === 'active' && !isCancelled) {
    endDate = new Date(now.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  const minValidStartDate = new Date(endDate.getTime() - (defaultDurationDays + 1) * 24 * 60 * 60 * 1000);
  if (!startDate || isNaN(startDate.getTime()) || startDate.getTime() < minValidStartDate.getTime() || startDate.getTime() >= endDate.getTime()) {
    startDate = new Date(endDate.getTime() - defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));
  const totalDays = Math.max(1, diffDays > 0 ? diffDays : defaultDurationDays);

  const msRemaining = Math.max(0, endDate.getTime() - now.getTime());
  const daysRemaining = Math.min(totalDays, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));

  const msElapsed = Math.max(0, now.getTime() - startDate.getTime());
  const daysCompleted = Math.min(totalDays, Math.max(0, Math.floor(msElapsed / (1000 * 60 * 60 * 24))));

  const isPeriodActive = daysRemaining > 0 && now.getTime() < endDate.getTime();

  const hasActiveAccess =
    subStatus === 'deactivated' || subStatus === 'payment_failed' || subStatus === 'suspended' ? false :
    isCancelled ? (isPeriodActive && daysRemaining > 0) :
    subStatus === 'active' || subStatus === 'free_plan' ? true :
    subStatus === 'trial' ? (isPeriodActive && clinic?.trial_completed !== true) :
    false;

  return {
    date: endDate,
    startDate,
    totalDays,
    daysCompleted,
    daysRemaining,
    isPeriodActive,
    isCancelled,
    hasActiveAccess
  };
}

function checkClinicSubscriptionValid(clinic, user, customNow) {
  if (!clinic && !user) return false;
  let targetClinic = clinic;
  let targetUser = user;
  if (clinic && clinic.role && (clinic.user_id || clinic.uid) && user && (user.clinic_id || user.subscription_status)) {
    targetClinic = user;
    targetUser = clinic;
  }
  const status = targetClinic?.subscription_status || targetUser?.clinic_subscription_status;
  if (status === 'deactivated' || status === 'payment_failed' || status === 'suspended') return false;
  const period = calculateSubscriptionPeriod(targetClinic, targetUser, customNow);
  return period.hasActiveAccess;
}

// -----------------------------------------------------------------------------
// Test Group 1: Days Calculation Math (Remaining Days & Completed Days)
// -----------------------------------------------------------------------------
console.log('--- Test Group 1: Days Calculation Math (Remaining vs Completed) ---');

runTest('1.1: Plan activated today has 30 days remaining and 0 days completed', () => {
  const now = new Date('2026-11-25T10:00:00.000Z');
  const activatedAt = new Date('2026-11-25T10:00:00.000Z');
  const periodEnd = new Date('2026-12-25T10:00:00.000Z');

  const clinic = {
    subscription_status: 'active',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  const period = calculateSubscriptionPeriod(clinic, null, now);
  assert.strictEqual(period.totalDays, 30, 'Total days should be 30');
  assert.strictEqual(period.daysCompleted, 0, 'Completed days on Day 0 should be 0');
  assert.strictEqual(period.daysRemaining, 30, 'Remaining days on Day 0 should be 30');
  assert.strictEqual(period.hasActiveAccess, true, 'Active plan must have access');
});

runTest('1.2: Plan activated 10 days ago has 20 days remaining and 10 days completed', () => {
  const activatedAt = new Date('2026-11-15T10:00:00.000Z');
  const periodEnd = new Date('2026-12-15T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z'); // 10 days later

  const clinic = {
    subscription_status: 'active',
    subscription_plan: 'clinic',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  const period = calculateSubscriptionPeriod(clinic, null, now);
  assert.strictEqual(period.totalDays, 30, 'Total days should be 30');
  assert.strictEqual(period.daysCompleted, 10, 'Completed days should be 10');
  assert.strictEqual(period.daysRemaining, 20, 'Remaining days should be 20');
  assert.strictEqual(period.daysCompleted + period.daysRemaining, period.totalDays, 'Completed + remaining should equal total');
});

runTest('1.3: Plan activated 365-day annual cycle calculates accurately', () => {
  const activatedAt = new Date('2026-01-01T00:00:00.000Z');
  const periodEnd = new Date('2027-01-01T00:00:00.000Z');
  const now = new Date('2026-04-11T00:00:00.000Z'); // 100 days later

  const clinic = {
    subscription_status: 'active',
    subscription_plan: 'multispecialty',
    subscription_billing_cycle: 'annual',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  const period = calculateSubscriptionPeriod(clinic, null, now);
  assert.strictEqual(period.totalDays, 365, 'Total days should be 365');
  assert.strictEqual(period.daysCompleted, 100, 'Completed days should be 100');
  assert.strictEqual(period.daysRemaining, 265, 'Remaining days should be 265');
});

runTest('1.4: Fully elapsed period results in 0 remaining days and expired access', () => {
  const activatedAt = new Date('2026-10-01T10:00:00.000Z');
  const periodEnd = new Date('2026-10-31T10:00:00.000Z');
  const now = new Date('2026-11-01T10:00:00.000Z'); // 1 day after end

  const clinic = {
    subscription_status: 'cancelled',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
    subscription_cancelled_at: activatedAt.toISOString(),
  };

  const period = calculateSubscriptionPeriod(clinic, null, now);
  assert.strictEqual(period.daysRemaining, 0, 'Remaining days must be 0 for expired plan');
  assert.strictEqual(period.daysCompleted, 30, 'Completed days clamped to total');
  assert.strictEqual(period.hasActiveAccess, false, 'Expired plan must not have active access');
});

runTest('1.5: Missing activated_at with old created_at (180 days ago) bounds totalDays to 30', () => {
  const periodEnd = new Date('2026-12-25T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z');
  const oldCreatedAt = new Date('2026-05-01T10:00:00.000Z'); // 180+ days ago

  const clinic = {
    subscription_status: 'active',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    created_at: oldCreatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  const period = calculateSubscriptionPeriod(clinic, null, now);
  assert.strictEqual(period.totalDays, 30, 'Total days must be bounded to 30, not ballooned by created_at');
  assert.strictEqual(period.daysRemaining, 30, 'Days remaining must be 30');
  assert.strictEqual(period.daysCompleted, 0, 'Days completed must be 0');
});

// -----------------------------------------------------------------------------
// Test Group 2: Cancellation with Remaining Days (Test & Real Plans)
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 2: Cancellation with Remaining Days (Test & Real Plans) ---');

runTest('2.1: Real plan cancelled today MUST have dashboard access for 30 remaining days', () => {
  const now = new Date('2026-11-25T10:00:00.000Z');
  const activatedAt = new Date('2026-11-25T08:00:00.000Z');
  const periodEnd = new Date('2026-12-25T08:00:00.000Z');

  // Clinic took plan today and cancelled immediately
  const clinic = {
    subscription_status: 'cancelled',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
    subscription_cancelled_at: now.toISOString(),
    cancel_at_period_end: true,
  };

  const isValid = checkClinicSubscriptionValid(clinic, null, now);
  const period = calculateSubscriptionPeriod(clinic, null, now);

  assert.strictEqual(isValid, true, 'Dashboard access MUST remain valid for remaining days');
  assert.strictEqual(period.daysRemaining, 30, 'Must have 30 remaining days');
  assert.strictEqual(period.hasActiveAccess, true, 'hasActiveAccess must be true');
});

runTest('2.2: Test plan (₹1 plan) cancelled on day 5 MUST have dashboard access for 25 remaining days', () => {
  const activatedAt = new Date('2026-11-20T10:00:00.000Z');
  const periodEnd = new Date('2026-12-20T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z'); // 5 days later

  const clinic = {
    subscription_status: 'cancelled',
    subscription_plan: 'test',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
    subscription_cancelled_at: now.toISOString(),
    cancel_at_period_end: true,
  };

  const isValid = checkClinicSubscriptionValid(clinic, null, now);
  const period = calculateSubscriptionPeriod(clinic, null, now);

  assert.strictEqual(isValid, true, 'Test plan dashboard access MUST remain available for remaining days');
  assert.strictEqual(period.daysRemaining, 25, 'Should have 25 remaining days');
  assert.strictEqual(period.daysCompleted, 5, 'Should have 5 completed days');
});

runTest('2.3: Multi-specialty plan cancelled on day 29 MUST have dashboard access for 1 remaining day', () => {
  const activatedAt = new Date('2026-10-27T10:00:00.000Z');
  const periodEnd = new Date('2026-11-26T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z'); // 29 days later

  const clinic = {
    subscription_status: 'cancelled',
    subscription_plan: 'multispecialty',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
    subscription_cancelled_at: now.toISOString(),
  };

  const isValid = checkClinicSubscriptionValid(clinic, null, now);
  const period = calculateSubscriptionPeriod(clinic, null, now);

  assert.strictEqual(isValid, true, 'Access must remain valid on day 29');
  assert.strictEqual(period.daysRemaining, 1, 'Should have 1 remaining day');
  assert.strictEqual(period.daysCompleted, 29, 'Should have 29 completed days');
});

runTest('2.4: Cancelled plan expired on day 31 MUST lose access and redirect to plans page', () => {
  const activatedAt = new Date('2026-10-25T10:00:00.000Z');
  const periodEnd = new Date('2026-11-24T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z'); // 1 day past periodEnd

  const clinic = {
    subscription_status: 'cancelled',
    subscription_plan: 'clinic',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
    subscription_cancelled_at: '2026-10-30T10:00:00.000Z',
  };

  const isValid = checkClinicSubscriptionValid(clinic, null, now);
  const period = calculateSubscriptionPeriod(clinic, null, now);

  assert.strictEqual(isValid, false, 'Expired cancelled plan must return false');
  assert.strictEqual(period.daysRemaining, 0, 'Remaining days must be 0');
  assert.strictEqual(period.hasActiveAccess, false, 'hasActiveAccess must be false');
});

runTest('2.5: Active plan with cancel_at_period_end on day 31 (expired) MUST lose access', () => {
  const activatedAt = new Date('2026-10-25T10:00:00.000Z');
  const periodEnd = new Date('2026-11-24T10:00:00.000Z');
  const now = new Date('2026-11-25T10:00:00.000Z'); // 1 day past periodEnd

  // In Firestore, scheduled cancellation leaves status 'active' until resolved
  const clinic = {
    subscription_status: 'active',
    cancel_at_period_end: true,
    cancel_effective_date: periodEnd.toISOString(),
    subscription_plan: 'clinic',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  const isValid = checkClinicSubscriptionValid(clinic, null, now);
  const period = calculateSubscriptionPeriod(clinic, null, now);

  assert.strictEqual(isValid, false, 'Expired scheduled cancellation must return false');
  assert.strictEqual(period.daysRemaining, 0, 'Remaining days must be 0');
  assert.strictEqual(period.hasActiveAccess, false, 'hasActiveAccess must be false for expired scheduled cancellation');
});

runTest('2.6: Swapped parameters (user, clinic) correctly resolves active access', () => {
  const now = new Date('2026-11-25T10:00:00.000Z');
  const activatedAt = new Date('2026-11-25T08:00:00.000Z');
  const periodEnd = new Date('2026-12-25T08:00:00.000Z');

  const user = {
    user_id: 'usr_123',
    role: 'clinic_admin',
    clinic_id: 'cln_123',
    clinic_subscription_status: 'active'
  };
  const clinic = {
    clinic_id: 'cln_123',
    subscription_status: 'active',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: activatedAt.toISOString(),
    subscription_period_end: periodEnd.toISOString(),
  };

  // Call with swapped args: checkClinicSubscriptionValid(user, clinic)
  const isValid = checkClinicSubscriptionValid(user, clinic, now);
  assert.strictEqual(isValid, true, 'checkClinicSubscriptionValid must handle swapped parameters safely');
});

// -----------------------------------------------------------------------------
// Test Group 3: Source Code Inspection & Route Guard Hardening
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 3: Source Code Route Guard Protection ---');

runTest('3.1: App.tsx ClinicProtectedRoute does NOT blindly redirect on subStatus === "cancelled"', () => {
  const appContent = fs.readFileSync(path.join(projectRoot, 'src/App.tsx'), 'utf-8');
  assert.ok(
    !appContent.includes("subStatus === 'cancelled'"),
    'App.tsx should not contain raw subStatus === "cancelled" redirect in ClinicProtectedRoute'
  );
  assert.ok(
    appContent.includes('isClinicSubActive(user, clinic)'),
    'App.tsx must use isClinicSubActive(user, clinic) for subscription protection'
  );
});

runTest('3.2: App.tsx ClinicSubscriptionRoute auto-forwards active/grace clinics to dashboard', () => {
  const appContent = fs.readFileSync(path.join(projectRoot, 'src/App.tsx'), 'utf-8');
  assert.ok(
    appContent.includes('// If clinic subscription is still active (including cancelled plans with remaining days)'),
    'App.tsx ClinicSubscriptionRoute must handle active cancelled plans'
  );
});

runTest('3.3: ClinicLoginPage.tsx uses isClinicSubscriptionValid to prevent trapping in subscription-setup', () => {
  const loginContent = fs.readFileSync(path.join(projectRoot, 'src/screens/ClinicLoginPage.tsx'), 'utf-8');
  assert.ok(
    loginContent.includes('isClinicSubscriptionValid'),
    'ClinicLoginPage must import and use isClinicSubscriptionValid'
  );
  assert.ok(
    !loginContent.includes("subStatus !== 'active' && subStatus !== 'free_plan' && subStatus !== 'trial'"),
    'ClinicLoginPage must not use rigid subStatus checks that reject cancelled plans with remaining days'
  );
});

runTest('3.4: ClinicPendingApprovalPage.tsx uses isClinicSubscriptionValid', () => {
  const pendingContent = fs.readFileSync(path.join(projectRoot, 'src/screens/ClinicPendingApprovalPage.tsx'), 'utf-8');
  assert.ok(
    pendingContent.includes('isClinicSubscriptionValid'),
    'ClinicPendingApprovalPage must import and use isClinicSubscriptionValid'
  );
});

runTest('3.5: DashboardScreen.tsx displays remaining days and completed days banner for cancelled plan', () => {
  const dashboardContent = fs.readFileSync(path.join(projectRoot, 'src/screens/DashboardScreen.tsx'), 'utf-8');
  assert.ok(
    dashboardContent.includes('getSubscriptionPeriodEnd'),
    'DashboardScreen must import getSubscriptionPeriodEnd'
  );
  assert.ok(
    dashboardContent.includes('subPeriod.daysRemaining'),
    'DashboardScreen must reference subPeriod.daysRemaining'
  );
  assert.ok(
    dashboardContent.includes('subPeriod.daysCompleted'),
    'DashboardScreen must reference subPeriod.daysCompleted'
  );
});

runTest('3.6: SettingsScreen.tsx renders progress bar and remaining/completed days breakdown', () => {
  const settingsContent = fs.readFileSync(path.join(projectRoot, 'src/screens/SettingsScreen.tsx'), 'utf-8');
  assert.ok(
    settingsContent.includes('periodInfo.daysCompleted'),
    'SettingsScreen must display daysCompleted'
  );
  assert.ok(
    settingsContent.includes('periodInfo.daysRemaining'),
    'SettingsScreen must display daysRemaining'
  );
  assert.ok(
    settingsContent.includes('Subscription Cycle Days Visual Progress Bar'),
    'SettingsScreen must include subscription cycle progress bar'
  );
});

runTest('3.7: ClinicSubscriptionSetupPage.tsx prevents infinite redirect loops on expired cancelled plans', () => {
  const setupContent = fs.readFileSync(path.join(projectRoot, 'src/screens/ClinicSubscriptionSetupPage.tsx'), 'utf-8');
  assert.ok(
    setupContent.includes('const isCancelledOrExpiring = Boolean(clinic?.cancel_at_period_end || clinic?.subscription_status === \'cancelled\');'),
    'ClinicSubscriptionSetupPage must check isCancelledOrExpiring'
  );
  assert.ok(
    setupContent.includes('const isAlreadySubscribed = isSubValid;'),
    'ClinicSubscriptionSetupPage must base isAlreadySubscribed on isSubValid'
  );
});

// -----------------------------------------------------------------------------
// Test Group 4: Webhook & Plan Resolution Integrity
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 4: Webhook & Plan Resolution Integrity ---');

runTest('4.1: functions/src/razorpay.ts preserves period end date on subscription.cancelled webhook', () => {
  const rzpContent = fs.readFileSync(path.join(projectRoot, 'functions/src/razorpay.ts'), 'utf-8');
  assert.ok(
    rzpContent.includes('subscription_period_end: periodEndIso'),
    'razorpay.ts must persist subscription_period_end on cancellation webhook'
  );
  assert.ok(
    rzpContent.includes('cancel_at_period_end: isFuture'),
    'razorpay.ts must set cancel_at_period_end based on whether period end is in future'
  );
});

runTest('4.2: functions/src/razorpay.ts maps "multi" and "multispecial" to "multispecialty" and contains all tier plan IDs', () => {
  const rzpContent = fs.readFileSync(path.join(projectRoot, 'functions/src/razorpay.ts'), 'utf-8');
  assert.ok(
    rzpContent.includes("normalizedTier = 'multispecialty';"),
    'razorpay.ts must normalize "multi" and "multispecial" tier to "multispecialty"'
  );
  assert.ok(
    rzpContent.includes('multispecial: {'),
    'RAZORPAY_PLANS must include multispecial alias'
  );
  assert.ok(
    rzpContent.includes('multi: {'),
    'RAZORPAY_PLANS must include multi alias'
  );
});

runTest('4.3: functions/src/razorpay.ts sets subscription_period_end on payment.captured and payment_link.paid', () => {
  const rzpContent = fs.readFileSync(path.join(projectRoot, 'functions/src/razorpay.ts'), 'utf-8');
  assert.ok(
    rzpContent.includes('subscription_period_end: periodEndIso,'),
    'razorpay.ts must set subscription_period_end on test plan payment.captured and payment link activations'
  );
});

runTest('4.4: functions/src/index.ts verifyRazorpayPayment normalizes aliases to "multispecialty" and has asia-south1 region', () => {
  const indexContent = fs.readFileSync(path.join(projectRoot, 'functions/src/index.ts'), 'utf-8');
  assert.ok(
    indexContent.includes('activePlan = "multispecialty";'),
    'index.ts verifyRazorpayPayment must normalize aliases to "multispecialty"'
  );
  assert.ok(
    indexContent.includes('export const verifyRazorpayPayment = onCall({ region: "asia-south1" }'),
    'index.ts verifyRazorpayPayment must have region: asia-south1'
  );
  assert.ok(
    indexContent.includes('export const createRazorpayOrder = onCall({ region: "asia-south1" }'),
    'index.ts createRazorpayOrder must have region: asia-south1'
  );
});

runTest('4.5: PhonePe / GPay Autopay cancellation simulation retains active dashboard access for 30-day period', () => {
  const day1 = new Date('2026-11-25T12:00:00Z');
  const day5 = new Date('2026-11-30T12:00:00Z');
  const day31 = new Date('2026-12-26T12:00:00Z');

  // Clinic subscribes on day 1 with 30-day period
  const periodEndIso = new Date('2026-12-25T12:00:00Z').toISOString();
  
  // On Day 5, user revokes UPI Autopay in PhonePe / GPay
  const clinicAfterPhonePeCancel = {
    clinic_id: 'c_phonepe_cancel',
    subscription_status: 'cancelled',
    subscription_plan: 'solo',
    subscription_billing_cycle: 'monthly',
    subscription_activated_at: day1.toISOString(),
    subscription_period_end: periodEndIso,
    cancel_at_period_end: true,
    cancel_effective_date: periodEndIso,
    subscription_cancelled_at: day5.toISOString()
  };

  // Check access on Day 5 (same day as cancel)
  const day5Period = calculateSubscriptionPeriod(clinicAfterPhonePeCancel, null, day5);
  assert.strictEqual(day5Period.daysRemaining, 25, 'Must have 25 days remaining on Day 5');
  assert.strictEqual(day5Period.daysCompleted, 5, 'Must have 5 days completed on Day 5');
  assert.strictEqual(day5Period.hasActiveAccess, true, 'Must have active dashboard access on Day 5');

  // Check access on Day 31 (after period end)
  const day31Period = calculateSubscriptionPeriod(clinicAfterPhonePeCancel, null, day31);
  assert.strictEqual(day31Period.daysRemaining, 0, 'Must have 0 days remaining on Day 31');
  assert.strictEqual(day31Period.hasActiveAccess, false, 'Must NOT have active dashboard access on Day 31');
});

console.log('\n================================================================');
console.log(`TEST RESULTS: ${passedTests}/${totalTests} tests passed (${Math.round((passedTests / totalTests) * 100)}%)`);
console.log('================================================================\n');

if (passedTests === totalTests) {
  console.log('🎉 All Subscription Cancellation Lifecycle tests passed with 100% success!\n');
  process.exit(0);
} else {
  console.error(`💥 ${totalTests - passedTests} test(s) failed!\n`);
  process.exit(1);
}
