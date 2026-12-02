import { doc, updateDoc, collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from './firebase';
import type { Clinic } from './types';
import { parseDateArg } from './format';
import { buildSubscriptionPlanChangeScheduledHtml, buildSubscriptionCancelledHtml } from './emailService';
import {
  sendWhatsAppClinicPlanUpgraded,
  sendWhatsAppClinicPlanDowngraded,
} from './whatsappClientService';

export interface SubscriptionPeriodInfo {
  date: Date;
  iso: string;
  formatted: string;
  startDate: Date;
  startIso: string;
  startFormatted: string;
  totalDays: number;
  daysCompleted: number;
  daysRemaining: number;
  isPeriodActive: boolean;
  isCancelled: boolean;
  hasActiveAccess: boolean;
}

/**
 * Computes the exact expiration/renewal date and active cycle dates of the subscription period.
 * Accurately tracks days completed, days remaining, and whether dashboard access remains valid.
 * For cancelled subscriptions, access remains fully valid for all remaining days until the period ends.
 */
export function getSubscriptionPeriodEnd(
  clinic: Partial<Clinic> | null | undefined,
  user?: any
): SubscriptionPeriodInfo {
  const now = new Date();
  const subStatus = clinic?.subscription_status || user?.clinic_subscription_status;
  const isCancelled = subStatus === 'cancelled' || Boolean(clinic?.cancel_at_period_end);
  const cycle = (clinic?.subscription_billing_cycle || (clinic as any)?.billing_cycle || user?.subscription_billing_cycle || 'monthly').toLowerCase();
  const defaultDurationDays = cycle === 'annual' ? 365 : 30;

  // Detect whether this clinic has any subscription history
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

  let endDate: Date | null = null;
  let startDate: Date | null = null;

  try {
    // 1. Period End Resolution
    if (clinic?.subscription_period_end) {
      const parsed = parseDateArg(clinic.subscription_period_end);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }

    if (!endDate && user?.subscription_period_end) {
      const parsed = parseDateArg(user.subscription_period_end);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }

    if (!endDate && clinic?.cancel_effective_date) {
      const parsed = parseDateArg(clinic.cancel_effective_date);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }

    if (!endDate && user?.cancel_effective_date) {
      const parsed = parseDateArg(user.cancel_effective_date);
      if (!isNaN(parsed.getTime())) endDate = parsed;
    }

    if (!endDate && (subStatus === 'trial' || clinic?.trial_ends_at || user?.trial_ends_at)) {
      const trialEnd = clinic?.trial_ends_at || user?.trial_ends_at;
      if (trialEnd) {
        const parsed = parseDateArg(trialEnd);
        if (!isNaN(parsed.getTime())) endDate = parsed;
      }
    }

    if (!endDate && (clinic?.subscription_activated_at || user?.subscription_activated_at)) {
      const actDate = parseDateArg(clinic?.subscription_activated_at || user?.subscription_activated_at);
      if (!isNaN(actDate.getTime())) {
        endDate = new Date(actDate.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
      }
    }

    if (!endDate && (clinic?.subscription_cancelled_at || user?.subscription_cancelled_at)) {
      const cancDate = parseDateArg(clinic?.subscription_cancelled_at || user?.subscription_cancelled_at);
      if (!isNaN(cancDate.getTime())) {
        endDate = new Date(cancDate.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
      }
    }

    // 2. Period Start Resolution
    if (clinic?.subscription_activated_at) {
      const actDate = parseDateArg(clinic.subscription_activated_at);
      if (!isNaN(actDate.getTime())) startDate = actDate;
    }
    if (!startDate && (clinic as any)?.trial_started_at) {
      const trStart = parseDateArg((clinic as any).trial_started_at);
      if (!isNaN(trStart.getTime())) startDate = trStart;
    }
    if (!startDate && clinic?.created_at) {
      const crDate = parseDateArg(clinic.created_at);
      if (!isNaN(crDate.getTime())) startDate = crDate;
    }
  } catch (err) {
    console.warn('Error computing subscription period dates:', err);
  }

  // Clinic has never subscribed -> No active access
  if (!hasSubHistory && !endDate) {
    const fallbackDate = new Date(now.getTime());
    return {
      date: fallbackDate,
      iso: fallbackDate.toISOString(),
      formatted: '—',
      startDate: fallbackDate,
      startIso: fallbackDate.toISOString(),
      startFormatted: '—',
      totalDays: 0,
      daysCompleted: 0,
      daysRemaining: 0,
      isPeriodActive: false,
      isCancelled: false,
      hasActiveAccess: false
    };
  }

  // Safe fallback to duration days from now if missing or invalid
  if (!endDate || isNaN(endDate.getTime())) {
    endDate = new Date(now.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  // For active non-cancelled plans whose end date elapsed without cancellation, project to current cycle end
  if (endDate.getTime() < now.getTime() && subStatus === 'active' && !isCancelled) {
    endDate = new Date(now.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  // Bounded start date relative to end date:
  // For any billing cycle, the cycle start date cannot precede (endDate - duration - 1 day)
  // or be >= endDate. This prevents stale clinic registration dates or unlinked trials from
  // ballooning total cycle days.
  const minValidStartDate = new Date(endDate.getTime() - (defaultDurationDays + 1) * 24 * 60 * 60 * 1000);
  if (!startDate || isNaN(startDate.getTime()) || startDate.getTime() < minValidStartDate.getTime() || startDate.getTime() >= endDate.getTime()) {
    startDate = new Date(endDate.getTime() - defaultDurationDays * 24 * 60 * 60 * 1000);
  }

  // Total duration in days
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));
  const totalDays = Math.max(1, diffDays > 0 ? diffDays : defaultDurationDays);

  // Remaining days calculation
  const msRemaining = Math.max(0, endDate.getTime() - now.getTime());
  const daysRemaining = Math.min(totalDays, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));

  // Completed days calculation
  const msElapsed = Math.max(0, now.getTime() - startDate.getTime());
  const daysCompleted = Math.min(totalDays, Math.max(0, Math.floor(msElapsed / (1000 * 60 * 60 * 24))));

  const isPeriodActive = daysRemaining > 0 && now.getTime() < endDate.getTime();

  // Access validation rule:
  // - Deactivated, payment failed, or suspended -> no access
  // - Cancelled (or cancel_at_period_end) -> access ONLY while period is active and daysRemaining > 0!
  // - Active or free plan -> active access
  // - Trial -> active while trial period is active and uncompleted
  const hasActiveAccess =
    subStatus === 'deactivated' || subStatus === 'payment_failed' || subStatus === 'suspended' ? false :
    isCancelled ? (isPeriodActive && daysRemaining > 0) :
    subStatus === 'active' || subStatus === 'free_plan' ? true :
    subStatus === 'trial' ? (isPeriodActive && clinic?.trial_completed !== true) :
    false;

  let iso = '';
  try {
    iso = endDate.toISOString();
  } catch {
    iso = new Date(now.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000).toISOString();
  }

  let formatted = '';
  try {
    formatted = endDate.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  } catch {
    formatted = '—';
  }

  let startIso = '';
  try {
    startIso = startDate.toISOString();
  } catch {
    startIso = '';
  }

  let startFormatted = '';
  try {
    startFormatted = startDate.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  } catch {
    startFormatted = '—';
  }

  return {
    date: endDate,
    iso,
    formatted,
    startDate,
    startIso,
    startFormatted,
    totalDays,
    daysCompleted,
    daysRemaining,
    isPeriodActive,
    isCancelled,
    hasActiveAccess
  };
}

/**
 * Validates whether a clinic has active dashboard access.
 * Returns true if:
 * 1. Plan status is 'active' or 'free_plan'.
 * 2. Plan status is 'trial' and trial period is still running.
 * 3. Plan status is 'cancelled' (or cancel_at_period_end) and remaining days > 0.
 * Returns false if plan is deactivated, payment failed, or cancelled and expired (0 days remaining).
 */
export function isClinicSubscriptionValid(
  clinic: any,
  user?: any
): boolean {
  if (!clinic && !user) return false;

  // Defensive: if arguments were passed in reverse order (user, clinic), normalize safely
  let targetClinic = clinic;
  let targetUser = user;
  if (clinic && clinic.role && (clinic.user_id || clinic.uid) && user && (user.clinic_id || user.subscription_status)) {
    targetClinic = user;
    targetUser = clinic;
  }

  const status = targetClinic?.subscription_status || targetUser?.clinic_subscription_status;

  if (status === 'deactivated' || status === 'payment_failed' || status === 'suspended') {
    return false;
  }

  // Canonical determination via getSubscriptionPeriodEnd
  // Properly honors cancelled plans with daysRemaining > 0, while correctly expiring them at 0 days
  const periodInfo = getSubscriptionPeriodEnd(targetClinic, targetUser);
  return periodInfo.hasActiveAccess;
}

/**
 * Checks if a subscription has reached the end of its active billing period and resolves
 * any pending scheduled cancellations or scheduled plan upgrades/downgrades.
 */
export async function checkAndResolveSubscriptionPeriod(clinic: Clinic, userId?: string | null): Promise<boolean> {
  if (!clinic?.clinic_id) return false;

  const now = new Date();
  const periodInfo = getSubscriptionPeriodEnd(clinic);
  const nowIso = now.toISOString();

  // 1. Resolve Scheduled Cancellation if period has ended
  if (clinic.cancel_at_period_end) {
    const cancelTarget = clinic.cancel_effective_date 
      ? parseDateArg(clinic.cancel_effective_date) 
      : periodInfo.date;

    if (!isNaN(cancelTarget.getTime()) && now.getTime() >= cancelTarget.getTime()) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.clinic_id), {
          subscription_status: 'cancelled',
          cancel_at_period_end: false,
          subscription_period_end: cancelTarget.toISOString(),
          subscription_cancelled_at: nowIso,
          subscription_updated_at: nowIso
        });

        if (userId) {
          await updateDoc(doc(db, 'users', userId), {
            clinic_subscription_status: 'cancelled',
            subscription_period_end: cancelTarget.toISOString(),
            cancel_at_period_end: false
          }).catch(() => {});
        }
        return true;
      } catch (err) {
        console.warn('Error resolving period-end cancellation:', err);
      }
    }
  }

  // 2. Resolve Scheduled Plan Change (Upgrade / Downgrade) if period has ended
  if (clinic.change_scheduled && clinic.scheduled_plan) {
    const changeTarget = clinic.scheduled_effective_date
      ? parseDateArg(clinic.scheduled_effective_date)
      : periodInfo.date;

    if (!isNaN(changeTarget.getTime()) && now.getTime() >= changeTarget.getTime()) {
      try {
        const targetTier = clinic.scheduled_plan.toLowerCase();
        const targetCycle = (clinic.scheduled_billing_cycle || 'monthly').toLowerCase();
        const durationDays = targetCycle === 'annual' ? 365 : 30;
        const newPeriodEndIso = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();

        await updateDoc(doc(db, 'clinics', clinic.clinic_id), {
          subscription_status: 'active',
          subscription_plan: targetTier,
          subscription_billing_cycle: targetCycle,
          subscription_period_end: newPeriodEndIso,
          subscription_activated_at: nowIso,
          subscription_updated_at: nowIso,
          previous_plan: clinic.subscription_plan,
          change_scheduled: false,
          scheduled_plan: null,
          scheduled_billing_cycle: null,
          scheduled_effective_date: null,
          scheduled_change_type: null,
          // Prevents onClinicSubscriptionStatusChanged from sending a generic sub_activated message
          // since the plan-change WhatsApp was already dispatched when the user scheduled the change.
          last_schedule_resolved_at: nowIso,
        });

        if (userId) {
          await updateDoc(doc(db, 'users', userId), {
            clinic_subscription_status: 'active',
            subscription_plan: targetTier,
            subscription_billing_cycle: targetCycle
          }).catch(() => {});
        }
        return true;
      } catch (err) {
        console.warn('Error resolving period-end plan change:', err);
      }
    }
  }

  return false;
}

/**
 * Schedules a plan upgrade or downgrade to take effect at the end of the current billing cycle.
 * Current plan remains active and accessible with full entitlements until that date.
 */
export async function scheduleSubscriptionPlanChange(
  clinic: Clinic,
  user: any,
  targetTier: string,
  targetCycle: string,
  type: 'upgrade' | 'downgrade'
): Promise<{ ok: boolean; effectiveDate: string; error?: string }> {
  try {
    const periodInfo = getSubscriptionPeriodEnd(clinic);
    const nowIso = new Date().toISOString();
    const currentTier = (clinic.subscription_plan || 'clinic').toLowerCase();

    // 1. Update clinic document with scheduled change (current plan remains active!)
    await updateDoc(doc(db, 'clinics', clinic.clinic_id), {
      change_scheduled: true,
      scheduled_plan: targetTier.toLowerCase(),
      scheduled_billing_cycle: targetCycle.toLowerCase(),
      scheduled_change_type: type,
      scheduled_effective_date: periodInfo.iso,
      scheduled_at: nowIso,
      subscription_period_end: periodInfo.iso,
      subscription_updated_at: nowIso
    });

    // 2. Log record to subscriptions collection
    await addDoc(collection(db, 'subscriptions'), {
      clinic_id: clinic.clinic_id,
      clinic_name: clinic.name,
      plan_name: `${targetTier.toUpperCase()} Plan (${targetCycle.toUpperCase()})`,
      tier: targetTier.toLowerCase(),
      billing_cycle: targetCycle.toLowerCase(),
      status: 'scheduled_change',
      change_type: type,
      effective_date: periodInfo.iso,
      previous_plan: currentTier,
      created_at: serverTimestamp()
    }).catch(e => console.warn('Sub schedule log warning:', e));

    // 3. Dispatch branded email notification informing user that current plan stays active until period end
    const adminEmail = user?.email || clinic.email;
    if (adminEmail) {
      try {
        const planPricing: Record<string, Record<string, number>> = {
          solo: { monthly: 2999, annual: 29990 },
          clinic: { monthly: 5999, annual: 59990 },
          multispecialty: { monthly: 11999, annual: 119990 },
        };
        const planAmount = planPricing[targetTier.toLowerCase()]?.[targetCycle.toLowerCase()] || 5999;
        const invNumber = `VIITSA-SCHED-${Date.now().toString().slice(-6)}`;

        const sendInstantEmail = httpsCallable(functions, 'sendInstantEmail');
        await sendInstantEmail({
          to: adminEmail,
          subject: `Plan Change Scheduled: Switching to ${targetTier.toUpperCase()} Plan on ${periodInfo.formatted} | Viitsa Healthcare`,
          invoiceData: {
            invoiceNumber: invNumber,
            invoiceDate: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
            status: 'ACTIVE',
            clinicName: clinic.name,
            customerEmail: adminEmail,
            customerPhone: (clinic as any)?.phone || (clinic as any)?.contact_phone || '',
            planName: `${targetTier.toUpperCase()} Plan (${targetCycle.toUpperCase()})`,
            tier: targetTier.toLowerCase(),
            cycle: targetCycle.toLowerCase(),
            amount: planAmount,
            notes: `Scheduled ${type.toUpperCase()}. Takes effect on ${periodInfo.formatted} after active period ends.`
          },
          htmlContent: buildSubscriptionPlanChangeScheduledHtml({
            clinicName: clinic.name,
            currentPlan: `${currentTier.toUpperCase()} Plan`,
            newPlan: `${targetTier.toUpperCase()} Plan`,
            cycle: targetCycle,
            effectiveDate: periodInfo.formatted
          })
        });
      } catch (emErr) {
        console.warn('Could not dispatch plan change schedule email:', emErr);
      }
    }

    // 4. Dispatch WhatsApp notification (viitsa_clinic_plan_upgraded or viitsa_clinic_plan_downgraded)
    const clinicPhone = (clinic as any)?.phone || (clinic as any)?.contact_phone || user?.phone;
    if (clinicPhone) {
      try {
        const planPricing: Record<string, Record<string, number>> = {
          solo: { monthly: 2999, annual: 29990 },
          clinic: { monthly: 5999, annual: 59990 },
          multispecialty: { monthly: 11999, annual: 119990 },
        };
        const planAmount = planPricing[targetTier.toLowerCase()]?.[targetCycle.toLowerCase()] || 5999;
        if (type === 'upgrade') {
          await sendWhatsAppClinicPlanUpgraded({
            to: clinicPhone,
            clinicId: clinic.clinic_id,
            adminName: user?.name || clinic.owner_name || 'Doctor',
            clinicName: clinic.name,
            newPlan: `${targetTier.toUpperCase()} Plan`,
            previousPlan: `${currentTier.toUpperCase()} Plan`,
            effectiveDate: periodInfo.formatted,
            newAmount: planAmount,
            supportPhone: '+91 73961 11081',
          });
        } else {
          await sendWhatsAppClinicPlanDowngraded({
            to: clinicPhone,
            clinicId: clinic.clinic_id,
            adminName: user?.name || clinic.owner_name || 'Doctor',
            clinicName: clinic.name,
            currentPlan: `${currentTier.toUpperCase()} Plan`,
            downgradedPlan: `${targetTier.toUpperCase()} Plan`,
            effectiveDate: periodInfo.formatted,
            cycleEndDate: periodInfo.formatted,
            newAmount: planAmount,
            supportPhone: '+91 73961 11081',
          });
        }
      } catch (waErr) {
        console.warn('Could not dispatch WhatsApp plan change template:', waErr);
      }
    }

    return { ok: true, effectiveDate: periodInfo.formatted };
  } catch (err: any) {
    console.error('Error scheduling plan change:', err);
    return { ok: false, effectiveDate: '', error: err?.message || 'Failed to schedule plan change' };
  }
}

/**
 * Reverts / cancels a scheduled plan change, keeping the user on their current active plan.
 */
export async function cancelScheduledPlanChange(clinicId: string): Promise<boolean> {
  try {
    await updateDoc(doc(db, 'clinics', clinicId), {
      change_scheduled: false,
      scheduled_plan: null,
      scheduled_billing_cycle: null,
      scheduled_effective_date: null,
      scheduled_change_type: null,
      subscription_updated_at: new Date().toISOString()
    });
    return true;
  } catch (err) {
    console.error('Error cancelling scheduled plan change:', err);
    return false;
  }
}

/**
 * Schedules a subscription cancellation to take effect at the end of the paid billing period.
 * Does NOT cut off access immediately; plan remains active until the expiration date.
 */
export async function scheduleSubscriptionCancellation(
  clinic: Clinic,
  user: any,
  reasonText: string,
  feedback: string
): Promise<{ ok: boolean; effectiveDate: string; error?: string }> {
  try {
    const periodInfo = getSubscriptionPeriodEnd(clinic);
    const nowIso = new Date().toISOString();

    // 1. Update clinic document (subscription stays ACTIVE until periodEnd!)
    await updateDoc(doc(db, 'clinics', clinic.clinic_id), {
      cancel_at_period_end: true,
      cancel_effective_date: periodInfo.iso,
      cancellation_reason: reasonText,
      cancellation_feedback: feedback.trim(),
      subscription_auto_renew: false,
      subscription_period_end: periodInfo.iso,
      subscription_updated_at: nowIso
    });

    // 2. Log to subscription_cancellations collection
    await addDoc(collection(db, 'subscription_cancellations'), {
      clinic_id: clinic.clinic_id,
      clinic_name: clinic.name,
      user_id: user?.user_id || null,
      cancelled_by_email: user?.email || clinic.email || '',
      plan: clinic.subscription_plan || 'clinic',
      billing_cycle: (clinic as any).subscription_billing_cycle || 'monthly',
      reason: reasonText,
      feedback: feedback.trim(),
      effective_date: periodInfo.iso,
      created_at: serverTimestamp()
    }).catch(e => console.warn('Cancellation log warning:', e));

    // 3. Inform Razorpay / Backend Cloud Function with cancel_at_cycle_end: true
    try {
      const cancelFn = httpsCallable(functions, 'cancelClinicSubscription');
      await cancelFn({
        clinicId: clinic.clinic_id,
        reason: reasonText,
        feedback: feedback.trim(),
        cancelAtPeriodEnd: true,
        effectiveDate: periodInfo.iso
      });
    } catch (cfErr) {
      console.warn('Backend cancelClinicSubscription note:', cfErr);
    }

    // 4. Send official cancellation schedule email confirming active status until period end
    const adminEmail = user?.email || clinic.email;
    if (adminEmail) {
      try {
        const planName = `${(clinic.subscription_plan || 'Clinic').toUpperCase()} Plan`;
        const invNum = `VIITSA-CNCL-${Date.now().toString().slice(-6)}`;

        const sendInstantEmail = httpsCallable(functions, 'sendInstantEmail');
        await sendInstantEmail({
          to: adminEmail,
          subject: `Subscription Cancellation Scheduled: Active Until ${periodInfo.formatted} | Viitsa Healthcare`,
          invoiceData: {
            invoiceNumber: invNum,
            invoiceDate: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
            status: 'CANCELLED',
            clinicName: clinic.name,
            customerEmail: adminEmail,
            customerPhone: (clinic as any)?.phone || (clinic as any)?.contact_phone || '',
            planName,
            tier: (clinic.subscription_plan || 'clinic').toLowerCase(),
            cycle: ((clinic as any).subscription_billing_cycle || 'monthly').toLowerCase(),
            amount: 0,
            notes: `Cancellation scheduled for ${periodInfo.formatted}. Reason: ${reasonText}`
          },
          htmlContent: buildSubscriptionCancelledHtml({
            clinicName: clinic.name,
            planName,
            effectiveDate: periodInfo.formatted,
            reason: reasonText
          })
        });
      } catch (emErr) {
        console.warn('Could not dispatch cancellation schedule email:', emErr);
      }
    }

    return { ok: true, effectiveDate: periodInfo.formatted };
  } catch (err: any) {
    console.error('Error scheduling cancellation:', err);
    return { ok: false, effectiveDate: '', error: err?.message || 'Failed to schedule cancellation' };
  }
}

/**
 * Reverts / undoes a scheduled cancellation, restoring auto-renewal and keeping the subscription active.
 */
export async function revertSubscriptionCancellation(clinicId: string, userId?: string | null): Promise<boolean> {
  try {
    const nowIso = new Date().toISOString();
    await updateDoc(doc(db, 'clinics', clinicId), {
      cancel_at_period_end: false,
      cancel_effective_date: null,
      cancellation_reason: null,
      cancellation_feedback: null,
      subscription_auto_renew: true,
      subscription_status: 'active',
      subscription_updated_at: nowIso
    });
    if (userId) {
      await updateDoc(doc(db, 'users', userId), {
        clinic_subscription_status: 'active'
      }).catch(() => {});
    }
    return true;
  } catch (err) {
    console.error('Error reverting cancellation:', err);
    return false;
  }
}
