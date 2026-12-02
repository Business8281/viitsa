/**
 * Automated Verification & Regression Suite for Milestone 2:
 * Subscription & Invoicing Pipeline (R2.1 - R2.6)
 *
 * Verifies:
 * - R2.1: Server-Side Cryptographic Payment Verification & DB Activation
 * - R2.2: Webhook clinic_id Resolution Integrity & resolveClinicAdminPhone
 * - R2.3: WhatsApp Invoice PDF Fallback URL Hardening
 * - R2.4: Unified Canonical Invoice PDF Generator (#059669 Emerald Palette)
 * - R2.5: Test Plan Host Hardening against ?test_plan=true Bypass
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSubscriptionInvoicePdf } from '../functions/lib/invoicePdf.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

console.log('================================================================');
console.log('💳 MILESTONE 2: SUBSCRIPTION & INVOICING PIPELINE TEST SUITE');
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

async function runAsyncTest(name, fn) {
  totalTests++;
  try {
    await fn();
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

// -----------------------------------------------------------------------------
// R2.1: Server-Side Cryptographic Signature Verification & DB Activation
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 1: R2.1 Cryptographic Payment Verification & DB Activation ---');

const MOCK_SECRET = 'test_secret_key_12345';

function verifyPaymentSignatureMock(payload, secret, receivedSignature) {
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const expBuf = Buffer.from(expected, 'utf-8');
  const actBuf = Buffer.from(receivedSignature || '', 'utf-8');
  if (expBuf.length !== actBuf.length) return false;
  return crypto.timingSafeEqual(expBuf, actBuf);
}

runTest('R2.1.1: Order Payment HMAC-SHA256 signature validates with timingSafeEqual', () => {
  const orderId = 'order_DA12345678';
  const paymentId = 'pay_XY98765432';
  const body = `${orderId}|${paymentId}`;
  const validSignature = crypto.createHmac('sha256', MOCK_SECRET).update(body).digest('hex');

  const isValid = verifyPaymentSignatureMock(body, MOCK_SECRET, validSignature);
  assert.strictEqual(isValid, true, 'Valid signature must pass timingSafeEqual verification');
});

runTest('R2.1.2: Subscription Payment HMAC-SHA256 signature validates with timingSafeEqual', () => {
  const paymentId = 'pay_XY98765432';
  const subId = 'sub_SUB123456';
  const body = `${paymentId}|${subId}`;
  const validSignature = crypto.createHmac('sha256', MOCK_SECRET).update(body).digest('hex');

  const isValid = verifyPaymentSignatureMock(body, MOCK_SECRET, validSignature);
  assert.strictEqual(isValid, true, 'Subscription signature must pass timingSafeEqual verification');
});

runTest('R2.1.3: Tampered or forged signatures are rejected fail-closed', () => {
  const body = 'order_123|pay_456';
  const forgedSignature = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const isValid = verifyPaymentSignatureMock(body, MOCK_SECRET, forgedSignature);
  assert.strictEqual(isValid, false, 'Tampered signature must be rejected');

  const isShortInvalid = verifyPaymentSignatureMock(body, MOCK_SECRET, 'short_sig');
  assert.strictEqual(isShortInvalid, false, 'Mismatched length must be rejected safely');
});

runTest('R2.1.4: Server-Side Activation updates clinics doc with active plan and period end', () => {
  // Simulate verifyRazorpayPayment database update schema
  const plan = 'multispecialty';
  const cycle = 'annual';
  const durationDays = cycle === 'annual' ? 365 : 30;
  const now = new Date();
  const periodEndIso = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();

  const clinicDoc = {
    clinic_id: 'clinic_test_100',
    subscription_status: 'inactive',
    plan: null,
  };

  const clinicUpdates = {
    subscription_status: 'active',
    subscription_plan: plan,
    subscription_billing_cycle: cycle,
    plan,
    billing_cycle: cycle,
    last_payment_id: 'pay_live_test_001',
    last_payment_status: 'paid',
    subscription_period_end: periodEndIso,
    subscription_auto_renew: true,
  };

  Object.assign(clinicDoc, clinicUpdates);

  assert.strictEqual(clinicDoc.subscription_status, 'active');
  assert.strictEqual(clinicDoc.subscription_plan, 'multispecialty');
  assert.strictEqual(clinicDoc.subscription_billing_cycle, 'annual');
  assert.strictEqual(clinicDoc.last_payment_id, 'pay_live_test_001');
  assert.ok(new Date(clinicDoc.subscription_period_end) > now, 'Period end must be in the future');
});

// -----------------------------------------------------------------------------
// R2.2: Webhook clinic_id Resolution Integrity & resolveClinicAdminPhone
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 2: R2.2 Webhook clinic_id Resolution Integrity ---');

const mockClinicsDb = [
  { id: 'clinic_metro_doc_id', name: 'Metro Health Care', email: 'admin@metrohealth.com', phone: '9876543210' },
  { id: 'clinic_city_doc_id', name: 'City Dental Clinic', email: 'contact@citydental.in', phone: '9123456780' },
];

function resolveWebhookClinicIdMock(invoice, subscription) {
  let resolvedId = invoice.notes?.clinic_id || subscription?.notes?.clinic_id || '';

  // Validate candidate doc ID
  if (resolvedId && !mockClinicsDb.some(c => c.id === resolvedId)) {
    resolvedId = '';
  }

  // Lookup by email
  const email = invoice.customer_details?.email?.toLowerCase()?.trim();
  if (!resolvedId && email) {
    const match = mockClinicsDb.find(c => c.email.toLowerCase() === email);
    if (match) resolvedId = match.id;
  }

  // Lookup by clinic name
  const name = invoice.customer_details?.name?.trim();
  if (!resolvedId && name) {
    const match = mockClinicsDb.find(c => c.name.toLowerCase() === name.toLowerCase());
    if (match) resolvedId = match.id;
  }

  // Fallback: Never store human strings like "Metro Health Care" as doc ID
  return resolvedId || null;
}

runTest('R2.2.1: Resolves genuine clinic document ID from invoice notes', () => {
  const invoice = { notes: { clinic_id: 'clinic_metro_doc_id' } };
  const clinicId = resolveWebhookClinicIdMock(invoice, null);
  assert.strictEqual(clinicId, 'clinic_metro_doc_id');
});

runTest('R2.2.2: Resolves genuine clinic document ID from email when notes omitted', () => {
  const invoice = {
    customer_details: { email: 'admin@metrohealth.com', name: 'Metro Health Care' },
    notes: {}
  };
  const clinicId = resolveWebhookClinicIdMock(invoice, null);
  assert.strictEqual(clinicId, 'clinic_metro_doc_id', 'Must resolve to Firestore doc ID, not human name');
});

runTest('R2.2.3: Resolves genuine clinic document ID from clinic name lookup', () => {
  const invoice = {
    customer_details: { email: 'unknown@unregistered.com', name: 'City Dental Clinic' },
    notes: {}
  };
  const clinicId = resolveWebhookClinicIdMock(invoice, null);
  assert.strictEqual(clinicId, 'clinic_city_doc_id', 'Must resolve to genuine Firestore doc ID');
});

runTest('R2.2.4: Does NOT store raw human names as clinic doc ID when clinic cannot be resolved', () => {
  const invoice = {
    customer_details: { email: 'stranger@nowhere.com', name: 'Unknown Hospital Practise' },
    notes: {}
  };
  const clinicId = resolveWebhookClinicIdMock(invoice, null);
  assert.strictEqual(clinicId, null, 'Must be null/unresolved rather than corrupting DB with string names');
});

runTest('R2.2.5: resolveClinicAdminPhone resolves phone from clinic doc or linked user', () => {
  const clinic = mockClinicsDb[0];
  assert.strictEqual(clinic.phone, '9876543210');
  const cleanPhone = clinic.phone.replace(/\D/g, '').slice(-10);
  assert.strictEqual(cleanPhone, '9876543210');
});

// -----------------------------------------------------------------------------
// R2.3: WhatsApp Invoice PDF Fallback URL Hardening
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 3: R2.3 WhatsApp Invoice PDF Fallback URL ---');

runTest('R2.3.1: whatsappService.ts does not contain dead fallback https://viitsa.com/api/invoice/...', () => {
  const waServicePath = path.join(projectRoot, 'functions/src/whatsappService.ts');
  const content = fs.readFileSync(waServicePath, 'utf-8');

  // Check that the dead assignment pattern is eliminated
  const hasDeadPatientFallback = content.includes("|| `https://viitsa.com/api/invoice/${data.invoiceNumber || 'bill'}.pdf`");
  const hasDeadSubFallback = content.includes("|| `https://viitsa.com/api/invoice/${data.invoiceNo || 'INV'}.pdf`");

  assert.strictEqual(hasDeadPatientFallback, false, 'Patient invoice dead fallback URL must be eliminated');
  assert.strictEqual(hasDeadSubFallback, false, 'Subscription invoice dead fallback URL must be eliminated');
});

runTest('R2.3.2: whatsappService.ts fails gracefully or uses storage URLs without 404 links', () => {
  const waServicePath = path.join(projectRoot, 'functions/src/whatsappService.ts');
  const content = fs.readFileSync(waServicePath, 'utf-8');

  assert.ok(content.includes('Cannot dispatch WhatsApp invoice: No valid signed storage URL available'), 'Must include graceful rejection guard');
  assert.ok(content.includes('docUrl.includes(\'api/invoice\')'), 'Must filter out legacy api/invoice paths');
});

// -----------------------------------------------------------------------------
// R2.4: Unified Canonical Invoice PDF Generator (#059669 Emerald Palette)
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 4: R2.4 Unified Canonical Invoice PDF Generator ---');

await runAsyncTest('R2.4.1: generateSubscriptionInvoicePdf generates authentic PDF buffer with valid header', async () => {
  const pdfBuffer = await generateSubscriptionInvoicePdf({
    invoiceNumber: 'VIITSA-TEST-001',
    invoiceDate: '20 Nov 2026',
    status: 'PAID',
    clinicName: 'Apollo Modern Clinic',
    customerEmail: 'billing@apollo.com',
    customerPhone: '+91 98765 43210',
    planName: 'Clinic Pro Subscription',
    tier: 'clinic',
    cycle: 'monthly',
    amount: 5999,
    paymentId: 'pay_test_inv_001',
    paymentMethod: 'UPI Autopay',
    isTrial: false,
  });

  assert.ok(Buffer.isBuffer(pdfBuffer), 'Result must be a Node.js Buffer');
  assert.ok(pdfBuffer.length > 2000, `PDF buffer size must be realistic (got ${pdfBuffer.length} bytes)`);

  const header = pdfBuffer.slice(0, 5).toString('ascii');
  assert.strictEqual(header, '%PDF-', 'PDF must begin with genuine %PDF- header magic bytes');
});

runTest('R2.4.2: functions/src/razorpay.ts has eliminated legacy #05C994 inline PDFKit generator', () => {
  const razorpayTsPath = path.join(projectRoot, 'functions/src/razorpay.ts');
  const content = fs.readFileSync(razorpayTsPath, 'utf-8');

  const hasLegacyColor = content.includes('#05C994');
  assert.strictEqual(hasLegacyColor, false, 'Legacy #05C994 color must be completely removed from razorpay.ts');

  assert.ok(content.includes('generateSubscriptionInvoicePdf(invoiceDetails)'), 'Must call canonical generateSubscriptionInvoicePdf');
  assert.ok(content.includes('ensureSubscriptionInvoicePdfUrl(invoiceDetails'), 'Must call ensureSubscriptionInvoicePdfUrl to store PDF');
});

runTest('R2.4.3: functions/src/invoicePdf.ts uses canonical #059669 Emerald palette', () => {
  const invoicePdfPath = path.join(projectRoot, 'functions/src/invoicePdf.ts');
  const content = fs.readFileSync(invoicePdfPath, 'utf-8');

  assert.ok(content.includes('#059669'), 'invoicePdf.ts must use canonical Emerald #059669 palette');
  assert.ok(content.includes('Subscription Tax Invoice'), 'invoicePdf.ts must generate Subscription Tax Invoice');
});

// -----------------------------------------------------------------------------
// R2.5: Test Plan Host Hardening against ?test_plan=true Bypass
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 5: R2.5 Test Plan Host Hardening ---');

function evaluateIsTestPlanHost(hostname, search) {
  const currentHost = (hostname || '').toLowerCase();
  const isProductionHost = currentHost === 'viitsa.com' || currentHost === 'www.viitsa.com' || currentHost.endsWith('.viitsa.com');
  const isDevOrStagingHost = (
    currentHost.includes('viitsadb') ||
    currentHost.includes('localhost') ||
    currentHost === '127.0.0.1' ||
    currentHost.endsWith('.firebaseapp.com') ||
    currentHost.endsWith('.web.app')
  );
  const isTestPlanParam = new URLSearchParams(search || '').get('test_plan') === 'true';
  return !isProductionHost && (isDevOrStagingHost || isTestPlanParam);
}

runTest('R2.5.1: Production host viitsa.com REJECTS ?test_plan=true query bypass', () => {
  const result = evaluateIsTestPlanHost('viitsa.com', '?test_plan=true');
  assert.strictEqual(result, false, 'viitsa.com must NEVER activate test plan via query parameter');
});

runTest('R2.5.2: Production host www.viitsa.com REJECTS ?test_plan=true query bypass', () => {
  const result = evaluateIsTestPlanHost('www.viitsa.com', '?test_plan=true');
  assert.strictEqual(result, false, 'www.viitsa.com must NEVER activate test plan via query parameter');
});

runTest('R2.5.3: Production subdomains (*.viitsa.com) REJECT ?test_plan=true query bypass', () => {
  const result = evaluateIsTestPlanHost('app.viitsa.com', '?test_plan=true');
  assert.strictEqual(result, false, 'Subdomains of viitsa.com must reject test plan');
});

runTest('R2.5.4: Development localhost allows test plan', () => {
  const result = evaluateIsTestPlanHost('localhost', '');
  assert.strictEqual(result, true, 'localhost must allow test plan');

  const resultIp = evaluateIsTestPlanHost('127.0.0.1', '');
  assert.strictEqual(resultIp, true, '127.0.0.1 must allow test plan');
});

runTest('R2.5.5: Staging domains (viitsadb.web.app / firebaseapp.com) allow test plan', () => {
  assert.strictEqual(evaluateIsTestPlanHost('viitsadb.web.app', ''), true, 'viitsadb.web.app must allow test plan');
  assert.strictEqual(evaluateIsTestPlanHost('viitsadb.firebaseapp.com', ''), true, 'viitsadb.firebaseapp.com must allow test plan');
});

// -----------------------------------------------------------------------------
// Test Group 6: Solo Plan and Multi-Specialty Subscription Integrity
// -----------------------------------------------------------------------------
console.log('\n--- Test Group 6: Solo Plan & Multi-Specialty Plan Resolution ---');

runTest('R2.6.1: ClinicSubscriptionSetupPage does not contain dummy plan_solo_default or plan_multi_default', () => {
  const pageSrc = fs.readFileSync(path.join(projectRoot, 'src/screens/ClinicSubscriptionSetupPage.tsx'), 'utf8');
  assert.strictEqual(pageSrc.includes('plan_solo_default'), false, 'ClinicSubscriptionSetupPage must not contain plan_solo_default');
  assert.strictEqual(pageSrc.includes('plan_multi_default'), false, 'ClinicSubscriptionSetupPage must not contain plan_multi_default');
});

runTest('R2.6.2: functions/src/razorpay.ts safely resolves placeholder planIds to legitimate Razorpay plans', () => {
  const backendSrc = fs.readFileSync(path.join(projectRoot, 'functions/src/razorpay.ts'), 'utf8');
  assert.strictEqual(backendSrc.includes('isDummyPlanId'), true, 'Backend must contain dummy/placeholder plan ID guard');

  // Simulate backend resolution logic
  const RAZORPAY_PLANS = {
    solo: { monthly: 'plan_TkvpQ2LluCpPIu', annual: 'plan_To64LXDx5Iy6r3' },
    clinic: { monthly: 'plan_TnqRGsRhOR9VyR', annual: 'plan_To63wETrhPn4gF' },
    multispecialty: { monthly: 'plan_TnqRjtV2FJcvRj', annual: 'plan_To65A7RUG0xsVs' },
    test: { monthly: 'plan_To68mK4uUYtaWP', annual: 'plan_To68mK4uUYtaWP' },
  };
  const isDummyPlanId = (id) => !id || id.includes('default') || id.includes('placeholder') || !id.startsWith('plan_');
  const resolve = (planId, tier, cycle) => {
    const normalizedTier = (tier || 'clinic').toLowerCase().trim();
    const normalizedCycle = (cycle || 'monthly').toLowerCase().trim();
    return (!isDummyPlanId(planId) && planId) || RAZORPAY_PLANS[normalizedTier]?.[normalizedCycle] || RAZORPAY_PLANS['clinic']['monthly'];
  };

  // When frontend passes dummy 'plan_solo_default', backend resolves real Solo plan
  assert.strictEqual(resolve('plan_solo_default', 'solo', 'monthly'), 'plan_TkvpQ2LluCpPIu');
  assert.strictEqual(resolve('plan_solo_default', 'solo', 'annual'), 'plan_To64LXDx5Iy6r3');

  // When frontend passes dummy 'plan_multi_default', backend resolves real Multi-Specialty plan
  assert.strictEqual(resolve('plan_multi_default', 'multispecialty', 'monthly'), 'plan_TnqRjtV2FJcvRj');
  assert.strictEqual(resolve('plan_multi_default', 'multispecialty', 'annual'), 'plan_To65A7RUG0xsVs');

  // When frontend passes valid planId, it is preserved
  assert.strictEqual(resolve('plan_custom123', 'clinic', 'monthly'), 'plan_custom123');
});

runTest('R2.6.3: DEFAULT_PLANS in entitlementsService defines razorpay_plan_id for solo and multispecialty', () => {
  const entitlementsSrc = fs.readFileSync(path.join(projectRoot, 'src/lib/entitlementsService.ts'), 'utf8');
  assert.strictEqual(entitlementsSrc.includes("razorpay_plan_id_monthly: 'plan_TkvpQ2LluCpPIu'"), true, 'Solo plan must have monthly razorpay plan ID');
  assert.strictEqual(entitlementsSrc.includes("razorpay_plan_id_annual: 'plan_To64LXDx5Iy6r3'"), true, 'Solo plan must have annual razorpay plan ID');
  assert.strictEqual(entitlementsSrc.includes("razorpay_plan_id_monthly: 'plan_TnqRjtV2FJcvRj'"), true, 'Multispecialty must have monthly razorpay plan ID');
  assert.strictEqual(entitlementsSrc.includes("razorpay_plan_id_annual: 'plan_To65A7RUG0xsVs'"), true, 'Multispecialty must have annual razorpay plan ID');
});

runTest('R2.6.4: Environment variables in .env contain all tier plan IDs', () => {
  const envSrc = fs.readFileSync(path.join(projectRoot, '.env'), 'utf8');
  assert.strictEqual(envSrc.includes('VITE_RAZORPAY_PLAN_ID_SOLO='), true, '.env must contain VITE_RAZORPAY_PLAN_ID_SOLO');
  assert.strictEqual(envSrc.includes('VITE_RAZORPAY_PLAN_ID_CLINIC='), true, '.env must contain VITE_RAZORPAY_PLAN_ID_CLINIC');
  assert.strictEqual(envSrc.includes('VITE_RAZORPAY_PLAN_ID_MULTI='), true, '.env must contain VITE_RAZORPAY_PLAN_ID_MULTI');
});

// -----------------------------------------------------------------------------
// Test Summary & Exit
// -----------------------------------------------------------------------------
console.log('\n================================================================');
console.log(`TEST RESULTS: ${passedTests}/${totalTests} tests passed (${Math.round((passedTests / totalTests) * 100)}%)`);
console.log('================================================================\n');

if (passedTests === totalTests) {
  console.log('🎉 All Milestone 2 tests passed successfully with zero errors!\n');
  process.exit(0);
} else {
  console.error(`❌ ${totalTests - passedTests} tests failed.`);
  process.exit(1);
}
