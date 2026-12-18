import { useEffect, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft, Users, Calendar, FileText, Pill, Receipt, Droplet, MapPin,
  AlertTriangle, Heart, Clock, Building2, Stethoscope, Download, Eye,
  Share2, CalendarPlus, CheckCircle2, RefreshCw, Sparkles, Phone, UserCheck,
} from 'lucide-react';
import { db } from '../lib/firebase';
import {
  collection, query, where, onSnapshot, doc, getDoc,
} from 'firebase/firestore';
import { usePatientAuth } from '../lib/patientAuth';
import { useAuth } from '../lib/auth';
import { useToast } from '../lib/toast';
import {
  formatDate, formatTime, formatRs, calculateAge, localDateISO,
} from '../lib/format';
import { downloadInvoicePDF } from '../lib/pdf';
import { PrescriptionView } from '../components/PrescriptionView';
import { InvoiceView } from '../components/InvoiceView';
import { Modal } from '../components/Modal';
import type { Appointment, Consultation, HealthReport, Invoice, Clinic, User } from '../lib/types';
import type { PatientTab } from './PatientBottomNav';

interface Props {
  patientId: string | null;
  onTab: (t: PatientTab) => void;
}

type RelativeSectionTab = 'appointments' | 'prescriptions' | 'reports' | 'bills';

export interface UnifiedRelative {
  key: string;
  primaryId: string;
  memberIds: string[];
  name: string;
  relationship: string;
  dob?: string | null;
  age?: number | null;
  gender?: string | null;
  blood_group?: string | null;
  allergies?: string | null;
  chronic_conditions?: string | null;
  address?: string | null;
  phone?: string | null;
  is_emergency?: boolean;
  clinic_ids: string[];
}

function isMeaningfulValue(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return lower !== 'none' && lower !== 'n/a' && lower !== 'not provided' && lower !== '—' && lower !== '-';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'R';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function PatientRelatives({ patientId, onTab }: Props) {
  const { account } = usePatientAuth();
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [rawRelatives, setRawRelatives] = useState<any[]>([]);
  const [loadingRelatives, setLoadingRelatives] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<RelativeSectionTab>('appointments');

  // Selected relative's live records
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [consults, setConsults] = useState<Consultation[]>([]);
  const [reports, setReports] = useState<HealthReport[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [clinicsMap, setClinicsMap] = useState<Map<string, Clinic>>(new Map());
  const [doctorsMap, setDoctorsMap] = useState<Map<string, User>>(new Map());
  const [loadingRecords, setLoadingRecords] = useState(false);

  // Modals
  const [viewingPrescription, setViewingPrescription] = useState<Consultation | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);

  const cleanPhone = useMemo(() => {
    const raw = account?.phone || (account as any)?.mobile || user?.phone || '';
    return raw.replace(/\D/g, '').slice(-10);
  }, [account, user]);

  const parentCandidateIds = useMemo(() => {
    const s = new Set<string>();
    if (patientId) s.add(patientId);
    if (account?.account_id) s.add(account.account_id);
    if (account?.id) s.add(account.id);
    if (user?.uid) s.add(user.uid);
    if (user?.user_id) s.add(user.user_id);
    if (user?.patient_account_id) s.add(user.patient_account_id);
    return Array.from(s).filter(Boolean);
  }, [patientId, account, user]);

  // 1. Live subscription to all sub_patients linked to this patient's phone or account ID across all clinics
  useEffect(() => {
    if (!cleanPhone && parentCandidateIds.length === 0) {
      setRawRelatives([]);
      setLoadingRelatives(false);
      return;
    }

    setLoadingRelatives(true);
    const docsById = new Map<string, any>();
    const unsubs: (() => void)[] = [];
    let settledCount = 0;
    const expectedQueries = (cleanPhone ? 1 : 0) + (parentCandidateIds.length > 0 ? 1 : 0);

    const flush = () => {
      settledCount++;
      setRawRelatives(Array.from(docsById.values()));
      if (settledCount >= expectedQueries) {
        setLoadingRelatives(false);
      }
    };

    if (cleanPhone) {
      const qByPhone = query(
        collection(db, 'sub_patients'),
        where('parent_phone', 'in', [cleanPhone, `+91${cleanPhone}`, `91${cleanPhone}`])
      );
      unsubs.push(
        onSnapshot(
          qByPhone,
          (snap) => {
            snap.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                docsById.delete(change.doc.id);
              } else {
                docsById.set(change.doc.id, { ...change.doc.data(), id: change.doc.id });
              }
            });
            snap.docs.forEach((d) => {
              docsById.set(d.id, { ...d.data(), id: d.id });
            });
            flush();
          },
          (err) => {
            console.warn('Relatives by phone snapshot error:', err);
            flush();
          }
        )
      );
    }

    if (parentCandidateIds.length > 0) {
      const qByParentId = query(
        collection(db, 'sub_patients'),
        where('parent_patient_id', 'in', parentCandidateIds.slice(0, 10))
      );
      unsubs.push(
        onSnapshot(
          qByParentId,
          (snap) => {
            snap.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                docsById.delete(change.doc.id);
              } else {
                docsById.set(change.doc.id, { ...change.doc.data(), id: change.doc.id });
              }
            });
            snap.docs.forEach((d) => {
              docsById.set(d.id, { ...d.data(), id: d.id });
            });
            flush();
          },
          (err) => {
            console.warn('Relatives by parent_patient_id snapshot error:', err);
            flush();
          }
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [cleanPhone, parentCandidateIds.join(',')]);

  // Group duplicate sub_patients registered across multiple clinics into unified profiles
  const relatives = useMemo<UnifiedRelative[]>(() => {
    const groups = new Map<string, UnifiedRelative>();

    rawRelatives.forEach((docData) => {
      const rawName = String(docData.name || docData.full_name || 'Relative').trim();
      const rawDob = String(docData.dob || '').trim();
      const groupKey = rawName ? `${rawName.toLowerCase()}_${rawDob}` : String(docData.id);

      const docIds = [docData.id, docData.patient_id].filter(Boolean) as string[];
      const existing = groups.get(groupKey);

      if (!existing) {
        const computedAge = rawDob ? calculateAge(rawDob) : null;
        groups.set(groupKey, {
          key: groupKey,
          primaryId: docData.patient_id || docData.id,
          memberIds: Array.from(new Set(docIds)),
          name: rawName,
          relationship: String(docData.relationship || 'Relative'),
          dob: rawDob || null,
          age: computedAge ?? (docData.age ? Number(docData.age) : null),
          gender: isMeaningfulValue(docData.gender) ? docData.gender.trim() : null,
          blood_group: isMeaningfulValue(docData.blood_group) ? docData.blood_group.trim() : null,
          allergies: isMeaningfulValue(docData.allergies) ? docData.allergies.trim() : null,
          chronic_conditions: isMeaningfulValue(docData.chronic_conditions) ? docData.chronic_conditions.trim() : null,
          address: isMeaningfulValue(account?.address)
            ? account!.address!.trim()
            : isMeaningfulValue(docData.address)
            ? docData.address.trim()
            : null,
          phone: cleanPhone || docData.parent_phone || docData.phone || null,
          is_emergency: Boolean(docData.is_emergency),
          clinic_ids: docData.clinic_id ? [docData.clinic_id] : [],
        });
      } else {
        docIds.forEach((id) => {
          if (!existing.memberIds.includes(id)) existing.memberIds.push(id);
        });
        if (!existing.dob && rawDob) {
          existing.dob = rawDob;
          existing.age = calculateAge(rawDob) ?? existing.age;
        }
        if (!existing.age && docData.age) existing.age = Number(docData.age);
        if (!existing.gender && isMeaningfulValue(docData.gender)) existing.gender = docData.gender.trim();
        if (!existing.blood_group && isMeaningfulValue(docData.blood_group)) existing.blood_group = docData.blood_group.trim();
        if (!existing.allergies && isMeaningfulValue(docData.allergies)) existing.allergies = docData.allergies.trim();
        if (!existing.chronic_conditions && isMeaningfulValue(docData.chronic_conditions)) {
          existing.chronic_conditions = docData.chronic_conditions.trim();
        }
        if (!existing.address && isMeaningfulValue(docData.address)) existing.address = docData.address.trim();
        if (docData.is_emergency) existing.is_emergency = true;
        if (docData.clinic_id && !existing.clinic_ids.includes(docData.clinic_id)) {
          existing.clinic_ids.push(docData.clinic_id);
        }
      }
    });

    return Array.from(groups.values());
  }, [rawRelatives, account?.address, cleanPhone]);

  // Auto-select first relative (or keep current selection valid)
  useEffect(() => {
    if (relatives.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (!selectedKey || !relatives.some((r) => r.key === selectedKey)) {
      setSelectedKey(relatives[0].key);
    }
  }, [relatives, selectedKey]);

  const selectedRelative = useMemo(
    () => relatives.find((r) => r.key === selectedKey) || null,
    [relatives, selectedKey]
  );

  // 2. Live subscriptions for the selected relative's strictly-isolated records
  useEffect(() => {
    if (!selectedRelative || selectedRelative.memberIds.length === 0) {
      setAppointments([]);
      setConsults([]);
      setReports([]);
      setInvoices([]);
      return;
    }

    setLoadingRecords(true);
    const memberIds = selectedRelative.memberIds.slice(0, 10);
    const unsubs: (() => void)[] = [];

    const ensureClinicLoaded = (cid?: string | null) => {
      if (!cid) return;
      setClinicsMap((prev) => {
        if (prev.has(cid)) return prev;
        getDoc(doc(db, 'clinics', cid))
          .then((snap) => {
            if (snap.exists()) {
              setClinicsMap((curr) => new Map(curr).set(cid, { ...snap.data(), clinic_id: snap.id } as Clinic));
            }
          })
          .catch(() => {});
        return prev;
      });
    };

    const ensureDoctorLoaded = (did?: string | null) => {
      if (!did) return;
      setDoctorsMap((prev) => {
        if (prev.has(did)) return prev;
        getDoc(doc(db, 'users', did))
          .then((snap) => {
            if (snap.exists()) {
              setDoctorsMap((curr) => new Map(curr).set(did, { ...snap.data(), user_id: snap.id } as User));
            }
          })
          .catch(() => {});
        return prev;
      });
    };

    selectedRelative.clinic_ids.forEach((cid) => ensureClinicLoaded(cid));

    // Appointments strictly for this relative's memberIds
    const apptQ = query(collection(db, 'appointments'), where('patient_id', 'in', memberIds));
    unsubs.push(
      onSnapshot(
        apptQ,
        (snap) => {
          const list = snap.docs.map((d) => {
            const data = d.data();
            ensureClinicLoaded(data.clinic_id);
            ensureDoctorLoaded(data.doctor_id);
            return { ...data, appointment_id: d.id, appt_id: d.id } as Appointment;
          });
          list.sort((a, b) => {
            const da = a.date || '';
            const dbDate = b.date || '';
            if (da !== dbDate) return dbDate.localeCompare(da);
            return (b.time_slot || '').localeCompare(a.time_slot || '');
          });
          setAppointments(list);
          setLoadingRecords(false);
        },
        (err) => {
          console.warn('Relative appointments snapshot error:', err);
          setLoadingRecords(false);
        }
      )
    );

    // Consultations / Prescriptions strictly for this relative's memberIds
    const consQ = query(collection(db, 'consultations'), where('patient_id', 'in', memberIds));
    unsubs.push(
      onSnapshot(
        consQ,
        (snap) => {
          const list = snap.docs.map((d) => {
            const data = d.data();
            ensureClinicLoaded(data.clinic_id);
            ensureDoctorLoaded(data.doctor_id);
            return { ...data, consult_id: d.id } as Consultation;
          });
          list.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
          setConsults(list);
        },
        (err) => console.warn('Relative consultations snapshot error:', err)
      )
    );

    // Lab / Health Reports strictly for this relative's memberIds (merged from health_reports + reports)
    const healthReportMap = new Map<string, HealthReport>();
    const syncReports = () => {
      const list = Array.from(healthReportMap.values());
      list.sort(
        (a, b) =>
          new Date((b as any).report_date || b.created_at || 0).getTime() -
          new Date((a as any).report_date || a.created_at || 0).getTime()
      );
      setReports(list);
    };

    unsubs.push(
      onSnapshot(
        query(collection(db, 'health_reports'), where('patient_id', 'in', memberIds)),
        (snap) => {
          snap.docs.forEach((d) => {
            const data = d.data();
            ensureClinicLoaded(data.clinic_id);
            healthReportMap.set(d.id, { ...data, report_id: d.id } as HealthReport);
          });
          syncReports();
        },
        (err) => console.warn('Relative health_reports snapshot error:', err)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'reports'), where('patient_id', 'in', memberIds)),
        (snap) => {
          snap.docs.forEach((d) => {
            const data = d.data();
            ensureClinicLoaded(data.clinic_id);
            if (!healthReportMap.has(d.id)) {
              healthReportMap.set(d.id, {
                ...data,
                report_id: d.id,
                report_type: data.report_type || data.title || data.test_name || data.name || 'Lab Report',
                created_at: data.created_at || data.date || new Date().toISOString(),
                original_file_url: data.original_file_url || data.file_url || data.download_url || '',
              } as HealthReport);
            }
          });
          syncReports();
        },
        () => {}
      )
    );

    // Invoices & Billing strictly for this relative's memberIds
    const rawInvoices = new Map<string, any>();
    const rawBilling = new Map<string, any>();

    const recomputeBills = () => {
      const processedKeys = new Set<string>();
      const combined: Invoice[] = [];

      for (const [id, inv] of rawInvoices.entries()) {
        const billId = inv.bill_id || id;
        processedKeys.add(id);
        if (inv.bill_id) processedKeys.add(inv.bill_id);

        const bill = rawBilling.get(billId) || rawBilling.get(id);
        const cid = inv.clinic_id || bill?.clinic_id;
        ensureClinicLoaded(cid);

        const totalAmount = Number(inv.total || inv.amount || bill?.amount || 0);
        const lineItems =
          Array.isArray(inv.line_items) && inv.line_items.length > 0
            ? inv.line_items
            : Array.isArray(bill?.line_items) && bill.line_items.length > 0
            ? bill.line_items
            : inv.consultation_fee
            ? [{ description: 'Consultation Fee', amount: inv.consultation_fee }]
            : [];

        combined.push({
          id,
          invoice_id: inv.invoice_id || id,
          invoice_number: inv.invoice_number || bill?.invoice_number || `INV-${id.slice(0, 8).toUpperCase()}`,
          receipt_number: inv.receipt_number || bill?.receipt_number,
          bill_id: billId,
          clinic_id: cid,
          patient_id: inv.patient_id || bill?.patient_id,
          doctor_id: inv.doctor_id || bill?.doctor_id,
          subtotal: Number(inv.subtotal || totalAmount),
          discount_amount: Number(inv.discount_amount || bill?.discount_amount || 0),
          total: totalAmount,
          amount: totalAmount,
          payment_status: (inv.payment_status || bill?.payment_status || 'paid').toLowerCase(),
          payment_method: inv.payment_method || bill?.payment_method || 'cash',
          upi_ref: inv.upi_ref || bill?.upi_ref || null,
          line_items: lineItems,
          visit_date: inv.visit_date || bill?.visit_date || inv.created_at || bill?.created_at,
          payment_date: inv.payment_date || bill?.payment_date,
          notes: inv.notes || bill?.notes || null,
          created_at: inv.created_at || bill?.created_at || new Date().toISOString(),
          clinic: inv.clinic || bill?.clinic || null,
        } as Invoice);
      }

      for (const [id, bill] of rawBilling.entries()) {
        if (!processedKeys.has(id) && (!bill.invoice_id || !processedKeys.has(bill.invoice_id))) {
          processedKeys.add(id);
          const cid = bill.clinic_id;
          ensureClinicLoaded(cid);

          const totalAmount = Number(bill.amount || bill.total || 0);
          const lineItems =
            Array.isArray(bill.line_items) && bill.line_items.length > 0
              ? bill.line_items
              : bill.consultation_fee
              ? [{ description: 'Consultation Fee', amount: bill.consultation_fee }]
              : [];

          combined.push({
            id,
            invoice_id: id,
            invoice_number: bill.invoice_number || `BILL-${id.slice(0, 8).toUpperCase()}`,
            bill_id: id,
            clinic_id: cid,
            patient_id: bill.patient_id,
            doctor_id: bill.doctor_id,
            subtotal: totalAmount,
            discount_amount: Number(bill.discount_amount || 0),
            total: totalAmount,
            amount: totalAmount,
            payment_status: (bill.payment_status || 'paid').toLowerCase(),
            payment_method: bill.payment_method || 'cash',
            upi_ref: bill.upi_ref || null,
            line_items: lineItems,
            visit_date: bill.created_at,
            payment_date: bill.payment_date,
            notes: bill.notes || null,
            created_at: bill.created_at || new Date().toISOString(),
            clinic: bill.clinic || null,
          } as Invoice);
        }
      }

      combined.sort((a, b) => {
        const ta = new Date(a.visit_date || a.created_at || 0).getTime();
        const tb = new Date(b.visit_date || b.created_at || 0).getTime();
        return tb - ta;
      });
      setInvoices(combined);
    };

    unsubs.push(
      onSnapshot(
        query(collection(db, 'invoices'), where('patient_id', 'in', memberIds)),
        (snap) => {
          rawInvoices.clear();
          snap.docs.forEach((d) => rawInvoices.set(d.id, { ...d.data(), id: d.id, invoice_id: d.id }));
          recomputeBills();
        },
        (err) => console.warn('Relative invoices snapshot error:', err)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'billing'), where('patient_id', 'in', memberIds)),
        (snap) => {
          rawBilling.clear();
          snap.docs.forEach((d) => rawBilling.set(d.id, { ...d.data(), id: d.id, bill_id: d.id }));
          recomputeBills();
        },
        (err) => console.warn('Relative billing snapshot error:', err)
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [selectedRelative?.key, selectedRelative?.memberIds.join(',')]);

  const todayStr = localDateISO();

  const upcomingAppointments = useMemo(
    () =>
      [...appointments]
        .filter((a) => (a.date || '') >= todayStr && a.status !== 'cancelled')
        .sort((a, b) => {
          if ((a.date || '') !== (b.date || '')) return (a.date || '').localeCompare(b.date || '');
          return (a.time_slot || '').localeCompare(b.time_slot || '');
        }),
    [appointments, todayStr]
  );

  const pastAppointments = useMemo(
    () =>
      [...appointments]
        .filter((a) => (a.date || '') < todayStr || a.status === 'cancelled')
        .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [appointments, todayStr]
  );

  const prescriptions = useMemo(
    () =>
      consults.filter((c) =>
        Boolean(
          (c.prescription && typeof c.prescription === 'string' && c.prescription.trim().length > 0) ||
            (Array.isArray((c as any).prescriptions) && (c as any).prescriptions.length > 0) ||
            (Array.isArray((c as any).medicines) && (c as any).medicines.length > 0) ||
            (c as any).diagnosis ||
            (c as any).advice
        )
      ),
    [consults]
  );

  const getMedicineNames = (c: any): string[] => {
    if (Array.isArray(c?.prescriptions) && c.prescriptions.length > 0) {
      return c.prescriptions.map((m: any) => m.name || m.medicine_name || 'Medicine').filter(Boolean);
    }
    if (Array.isArray(c?.medicines) && c.medicines.length > 0) {
      return c.medicines.map((m: any) => m.name || m.medicine_name || 'Medicine').filter(Boolean);
    }
    if (typeof c?.prescription === 'string') {
      return c.prescription
        .split('\n')
        .map((l: string) => l.trim().split(/[-–—|,]/)[0].trim())
        .filter((l: string) => l.length > 0);
    }
    return [];
  };

  const handleDownloadInvoice = async (inv: Invoice) => {
    if (!selectedRelative) return;
    const idKey = inv.invoice_id || inv.id || 'bill';
    try {
      setDownloadingInvoiceId(idKey);
      toast('Preparing invoice PDF...', 'info');
      const resolvedClinic = (inv.clinic_id ? clinicsMap.get(inv.clinic_id) : null) || inv.clinic;
      await downloadInvoicePDF(inv, resolvedClinic, selectedRelative.name);
      toast('Invoice PDF downloaded!', 'success');
    } catch {
      toast('Could not download PDF. Please try again.', 'error');
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5FAFA] pb-28">
      {/* Header */}
      <div className="bg-primary px-4 sm:px-6 pt-12 pb-6 relative overflow-hidden">
        <div
          className="absolute inset-0 opacity-10 pointer-events-none"
          style={{ backgroundImage: 'radial-gradient(circle at 85% 15%, white 0, transparent 50%)' }}
        />
        <div className="relative max-w-5xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => onTab('home')}
              aria-label="Back to home"
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition shrink-0"
            >
              <ChevronLeft size={18} />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-white truncate">Relatives & Family Care</h1>
              <p className="text-xs text-white/75 truncate">
                {relatives.length > 0
                  ? `${relatives.length} linked relative${relatives.length > 1 ? 's' : ''} under ${cleanPhone || 'your account'}`
                  : 'View profiles, visits, prescriptions & reports'}
              </p>
            </div>
          </div>

          {selectedRelative && (
            <button
              onClick={() => navigate(`/patient/book?relativeId=${encodeURIComponent(selectedRelative.primaryId)}`)}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-white text-primary px-3.5 py-2 text-xs font-bold shadow-sm hover:bg-white/95 active:scale-95 transition"
            >
              <CalendarPlus size={14} />
              <span>Book Visit</span>
            </button>
          )}
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 mt-5 space-y-5">
        {loadingRelatives ? (
          <div className="space-y-4">
            <div className="flex gap-3 overflow-hidden">
              {[1, 2].map((i) => (
                <div key={i} className="h-16 w-48 rounded-2xl bg-white border border-gray-100 animate-pulse" />
              ))}
            </div>
            <div className="h-44 rounded-2xl bg-white border border-gray-100 animate-pulse" />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 rounded-2xl bg-white border border-gray-100 animate-pulse" />
              ))}
            </div>
          </div>
        ) : relatives.length === 0 ? (
          <div className="bg-white rounded-2xl border border-gray-100 p-8 sm:p-12 text-center shadow-sm">
            <div className="h-16 w-16 rounded-2xl bg-[#E1F5EE] text-primary flex items-center justify-center mx-auto mb-4">
              <Users size={30} />
            </div>
            <h2 className="text-base sm:text-lg font-bold text-gray-900">No Relatives Linked Yet</h2>
            <p className="text-xs sm:text-sm text-gray-500 max-w-md mx-auto mt-1.5 leading-relaxed">
              When a clinic registers your parents, children, spouse, or friend under your phone number{' '}
              {cleanPhone ? <span className="font-semibold text-gray-700">({cleanPhone})</span> : ''}, their complete
              health profile, appointments, prescriptions, lab reports, and bills will automatically appear here.
            </p>
            <button
              onClick={() => onTab('home')}
              className="mt-6 inline-flex items-center gap-2 rounded-xl bg-primary text-white px-5 py-2.5 text-xs font-bold shadow-sm hover:opacity-95 transition"
            >
              Back to Dashboard
            </button>
          </div>
        ) : (
          <>
            {/* Relative Switcher Pills */}
            <div>
              <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2.5">
                Select Relative ({relatives.length})
              </p>
              <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-hide">
                {relatives.map((rel) => {
                  const isSelected = rel.key === selectedRelative?.key;
                  return (
                    <button
                      key={rel.key}
                      onClick={() => setSelectedKey(rel.key)}
                      className={`shrink-0 flex items-center gap-3 rounded-2xl px-4 py-3 border text-left transition-all ${
                        isSelected
                          ? 'bg-primary text-white border-primary shadow-sm'
                          : 'bg-white text-gray-800 border-gray-200 hover:border-primary/40'
                      }`}
                    >
                      <div
                        className={`h-10 w-10 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${
                          isSelected ? 'bg-white/20 text-white' : 'bg-[#E1F5EE] text-primary'
                        }`}
                      >
                        {getInitials(rel.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className={`text-sm font-bold truncate ${isSelected ? 'text-white' : 'text-gray-900'}`}>
                            {rel.name}
                          </p>
                          {rel.is_emergency && (
                            <span
                              className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full ${
                                isSelected ? 'bg-red-500 text-white' : 'bg-red-50 text-red-600'
                              }`}
                            >
                              Emergency
                            </span>
                          )}
                        </div>
                        <p className={`text-xs capitalize ${isSelected ? 'text-white/80' : 'text-gray-500'}`}>
                          {rel.relationship}
                          {rel.age ? ` • ${rel.age} yrs` : ''}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedRelative && (
              <>
                {/* Selected Relative Profile & Medical Card (hiding all empty fields) */}
                <div className="bg-white rounded-2xl border border-gray-100 p-5 sm:p-6 shadow-sm space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                      <div className="h-14 w-14 rounded-2xl bg-primary text-white flex items-center justify-center font-bold text-lg shrink-0 shadow-xs">
                        {getInitials(selectedRelative.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-lg sm:text-xl font-bold text-gray-900">{selectedRelative.name}</h2>
                          <span className="text-[11px] font-bold capitalize px-2.5 py-0.5 rounded-full bg-[#E1F5EE] text-primary border border-primary/20">
                            {selectedRelative.relationship}
                          </span>
                          {selectedRelative.blood_group && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-100">
                              <Droplet size={11} />
                              {selectedRelative.blood_group}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-gray-500 mt-1">
                          {selectedRelative.age !== null && selectedRelative.age !== undefined && (
                            <span>{selectedRelative.age} yrs</span>
                          )}
                          {selectedRelative.dob && (
                            <span>• DOB: {formatDate(selectedRelative.dob)}</span>
                          )}
                          {selectedRelative.gender && (
                            <span>• {selectedRelative.gender}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {account?.name && (
                      <div className="inline-flex items-center gap-2 self-start sm:self-center rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2">
                        <UserCheck size={14} className="text-primary shrink-0" />
                        <div className="text-xs">
                          <span className="text-gray-500">Primary Account: </span>
                          <span className="font-bold text-gray-800">{account.name}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Optional Demographic & Medical Details — strictly rendered ONLY when non-empty */}
                  {(selectedRelative.phone ||
                    selectedRelative.address ||
                    selectedRelative.allergies ||
                    selectedRelative.chronic_conditions) && (
                    <div className="pt-3 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {selectedRelative.phone && (
                        <div className="flex items-start gap-2.5 text-xs">
                          <Phone size={14} className="text-primary shrink-0 mt-0.5" />
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Contact Phone</p>
                            <p className="font-semibold text-gray-800 mt-0.5">{selectedRelative.phone}</p>
                          </div>
                        </div>
                      )}

                      {selectedRelative.address && (
                        <div className="flex items-start gap-2.5 text-xs">
                          <MapPin size={14} className="text-primary shrink-0 mt-0.5" />
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Residential Address</p>
                            <p className="font-semibold text-gray-800 mt-0.5">{selectedRelative.address}</p>
                          </div>
                        </div>
                      )}

                      {selectedRelative.allergies && (
                        <div className="flex items-start gap-2.5 rounded-xl bg-red-50/70 border border-red-100 px-3 py-2.5 text-xs">
                          <AlertTriangle size={14} className="text-red-600 shrink-0 mt-0.5" />
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-red-500">Known Allergies</p>
                            <p className="font-bold text-red-800 mt-0.5">{selectedRelative.allergies}</p>
                          </div>
                        </div>
                      )}

                      {selectedRelative.chronic_conditions && (
                        <div className="flex items-start gap-2.5 rounded-xl bg-amber-50/70 border border-amber-100 px-3 py-2.5 text-xs">
                          <Heart size={14} className="text-amber-600 shrink-0 mt-0.5" />
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-600">Chronic Conditions</p>
                            <p className="font-bold text-amber-900 mt-0.5">{selectedRelative.chronic_conditions}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Live Summary Counts Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <button
                    onClick={() => setActiveTab('appointments')}
                    className={`rounded-2xl p-4 border text-left transition ${
                      activeTab === 'appointments'
                        ? 'bg-white border-primary ring-2 ring-primary/10 shadow-sm'
                        : 'bg-white border-gray-100 shadow-xs hover:border-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500">Appointments</span>
                      <div className="h-8 w-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                        <Calendar size={16} />
                      </div>
                    </div>
                    <p className="text-2xl font-bold text-gray-900">{appointments.length}</p>
                    <p className="text-[11px] font-medium text-blue-600 mt-0.5">
                      {upcomingAppointments.length} upcoming • {pastAppointments.length} past
                    </p>
                  </button>

                  <button
                    onClick={() => setActiveTab('prescriptions')}
                    className={`rounded-2xl p-4 border text-left transition ${
                      activeTab === 'prescriptions'
                        ? 'bg-white border-primary ring-2 ring-primary/10 shadow-sm'
                        : 'bg-white border-gray-100 shadow-xs hover:border-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500">Prescriptions</span>
                      <div className="h-8 w-8 rounded-xl bg-[#E1F5EE] text-primary flex items-center justify-center">
                        <Pill size={16} />
                      </div>
                    </div>
                    <p className="text-2xl font-bold text-gray-900">{prescriptions.length}</p>
                    <p className="text-[11px] font-medium text-primary mt-0.5">
                      {prescriptions.length > 0 ? 'Tap to preview & print' : 'No Rx recorded yet'}
                    </p>
                  </button>

                  <button
                    onClick={() => setActiveTab('reports')}
                    className={`rounded-2xl p-4 border text-left transition ${
                      activeTab === 'reports'
                        ? 'bg-white border-primary ring-2 ring-primary/10 shadow-sm'
                        : 'bg-white border-gray-100 shadow-xs hover:border-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500">Lab Reports</span>
                      <div className="h-8 w-8 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                        <FileText size={16} />
                      </div>
                    </div>
                    <p className="text-2xl font-bold text-gray-900">{reports.length}</p>
                    <p className="text-[11px] font-medium text-orange-600 mt-0.5">
                      {reports.length > 0 ? 'Diagnostic files ready' : 'No reports uploaded'}
                    </p>
                  </button>

                  <button
                    onClick={() => setActiveTab('bills')}
                    className={`rounded-2xl p-4 border text-left transition ${
                      activeTab === 'bills'
                        ? 'bg-white border-primary ring-2 ring-primary/10 shadow-sm'
                        : 'bg-white border-gray-100 shadow-xs hover:border-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500">Bills & Receipts</span>
                      <div className="h-8 w-8 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center">
                        <Receipt size={16} />
                      </div>
                    </div>
                    <p className="text-2xl font-bold text-gray-900">{invoices.length}</p>
                    <p className="text-[11px] font-medium text-violet-600 mt-0.5">
                      {invoices.filter((i) => i.payment_status === 'pending').length > 0
                        ? `${invoices.filter((i) => i.payment_status === 'pending').length} pending`
                        : 'All settled'}
                    </p>
                  </button>
                </div>

                {/* Section Tabs */}
                <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
                  {(
                    [
                      { key: 'appointments', label: `Appointments (${appointments.length})`, icon: Calendar },
                      { key: 'prescriptions', label: `Prescriptions (${prescriptions.length})`, icon: Pill },
                      { key: 'reports', label: `Lab Reports (${reports.length})`, icon: FileText },
                      { key: 'bills', label: `Bills & Invoices (${invoices.length})`, icon: Receipt },
                    ] as { key: RelativeSectionTab; label: string; icon: any }[]
                  ).map(({ key, label, icon: Icon }) => (
                    <button
                      key={key}
                      onClick={() => setActiveTab(key)}
                      className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
                        activeTab === key
                          ? 'bg-primary text-white shadow-xs'
                          : 'bg-white text-gray-600 border border-gray-200 hover:border-primary/30'
                      }`}
                    >
                      <Icon size={14} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {/* Section Content */}
                {loadingRecords ? (
                  <div className="space-y-3">
                    {[1, 2].map((i) => (
                      <div key={i} className="h-28 rounded-2xl bg-white border border-gray-100 animate-pulse" />
                    ))}
                  </div>
                ) : activeTab === 'appointments' ? (
                  <div className="space-y-5">
                    {appointments.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center">
                        <Calendar size={34} className="text-gray-300 mx-auto mb-2.5" />
                        <p className="text-sm font-bold text-gray-800">
                          No appointments for {selectedRelative.name} yet
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Book an appointment directly for {selectedRelative.name} anytime.
                        </p>
                        <button
                          onClick={() =>
                            navigate(`/patient/book?relativeId=${encodeURIComponent(selectedRelative.primaryId)}`)
                          }
                          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-primary text-white px-4 py-2 text-xs font-bold"
                        >
                          <CalendarPlus size={14} />
                          <span>Book Appointment</span>
                        </button>
                      </div>
                    ) : (
                      <>
                        {upcomingAppointments.length > 0 && (
                          <div className="space-y-2.5">
                            <p className="text-xs font-bold uppercase tracking-wider text-primary">
                              Upcoming Appointments ({upcomingAppointments.length})
                            </p>
                            {upcomingAppointments.map((appt) => {
                              const docObj =
                                (appt.doctor_id ? doctorsMap.get(appt.doctor_id) : null) || (appt.doctor as User | undefined);
                              const clinicObj =
                                (appt.clinic_id ? clinicsMap.get(appt.clinic_id) : null) ||
                                (appt.clinic as Clinic | undefined);
                              return (
                                <div
                                  key={appt.appointment_id || appt.appt_id}
                                  className="bg-white rounded-2xl border border-primary/20 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                >
                                  <div className="space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-sm font-bold text-gray-900">
                                        {formatDate(appt.date)} • {formatTime(appt.time_slot)}
                                      </span>
                                      {appt.display_token && (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#E1F5EE] text-primary">
                                          Token {appt.display_token}
                                        </span>
                                      )}
                                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                                        {appt.status || 'scheduled'}
                                      </span>
                                    </div>
                                    <p className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                                      <Stethoscope size={13} className="text-primary" />
                                      <span>{docObj?.name || (appt as any).doctor_name || 'Doctor'}</span>
                                      {clinicObj?.name && (
                                        <>
                                          <span className="text-gray-300">•</span>
                                          <Building2 size={13} className="text-gray-400" />
                                          <span className="text-gray-500">{clinicObj.name}</span>
                                        </>
                                      )}
                                    </p>
                                    {isMeaningfulValue(appt.reason) && (
                                      <p className="text-xs text-gray-500">Reason: {appt.reason}</p>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {pastAppointments.length > 0 && (
                          <div className="space-y-2.5">
                            <p className="text-xs font-bold uppercase tracking-wider text-gray-400">
                              Past Visits ({pastAppointments.length})
                            </p>
                            {pastAppointments.map((appt) => {
                              const docObj =
                                (appt.doctor_id ? doctorsMap.get(appt.doctor_id) : null) || (appt.doctor as User | undefined);
                              const clinicObj =
                                (appt.clinic_id ? clinicsMap.get(appt.clinic_id) : null) ||
                                (appt.clinic as Clinic | undefined);
                              const isCancelled = appt.status === 'cancelled';
                              return (
                                <div
                                  key={appt.appointment_id || appt.appt_id}
                                  className="bg-white rounded-2xl border border-gray-100 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                >
                                  <div className="space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-sm font-semibold text-gray-800">
                                        {formatDate(appt.date)} • {formatTime(appt.time_slot)}
                                      </span>
                                      <span
                                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                          isCancelled
                                            ? 'bg-red-50 text-red-600'
                                            : 'bg-emerald-50 text-emerald-700'
                                        }`}
                                      >
                                        {appt.status || 'completed'}
                                      </span>
                                    </div>
                                    <p className="text-xs text-gray-600 flex items-center gap-1.5">
                                      <Stethoscope size={13} className="text-gray-400" />
                                      <span>{docObj?.name || (appt as any).doctor_name || 'Doctor'}</span>
                                      {clinicObj?.name && (
                                        <>
                                          <span className="text-gray-300">•</span>
                                          <span>{clinicObj.name}</span>
                                        </>
                                      )}
                                    </p>
                                    {isMeaningfulValue(appt.reason) && (
                                      <p className="text-xs text-gray-500">Reason: {appt.reason}</p>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ) : activeTab === 'prescriptions' ? (
                  <div className="space-y-3">
                    {prescriptions.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center">
                        <Pill size={34} className="text-gray-300 mx-auto mb-2.5" />
                        <p className="text-sm font-bold text-gray-800">
                          No prescriptions for {selectedRelative.name} yet
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Prescriptions written by doctors for {selectedRelative.name} will appear here automatically.
                        </p>
                      </div>
                    ) : (
                      prescriptions.map((presc) => {
                        const clinicObj =
                          (presc.clinic_id ? clinicsMap.get(presc.clinic_id) : null) ||
                          ((presc as any).clinic as Clinic | undefined);
                        const docObj =
                          (presc.doctor_id ? doctorsMap.get(presc.doctor_id) : null) ||
                          (presc.doctor as User | undefined);
                        const doctorName = docObj?.name || presc.doctor_name || 'Doctor';
                        const clinicName = clinicObj?.name || (presc as any).clinic_name || 'Clinic';
                        const meds = getMedicineNames(presc);

                        return (
                          <div
                            key={presc.consult_id}
                            className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-5 shadow-xs space-y-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-gray-900">
                                    {presc.diagnosis || 'Clinical Consultation'}
                                  </span>
                                  <span className="text-[11px] font-semibold text-gray-400">
                                    {formatDate(presc.created_at)}
                                  </span>
                                </div>
                                <p className="text-xs text-gray-600">
                                  Dr. {doctorName.replace(/^Dr\.?\s*/i, '')} • {clinicName}
                                </p>
                              </div>
                              {meds.length > 0 && (
                                <span className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-full bg-[#E1F5EE] text-primary">
                                  {meds.length} {meds.length === 1 ? 'Medicine' : 'Medicines'}
                                </span>
                              )}
                            </div>

                            {meds.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {meds.slice(0, 5).map((m, idx) => (
                                  <span
                                    key={idx}
                                    className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-50 text-slate-700 border border-slate-200/70"
                                  >
                                    {m}
                                  </span>
                                ))}
                                {meds.length > 5 && (
                                  <span className="text-[11px] font-semibold text-gray-400 px-1.5 py-1">
                                    +{meds.length - 5} more
                                  </span>
                                )}
                              </div>
                            )}

                            {isMeaningfulValue((presc as any).follow_up_date) && (
                              <p className="text-xs font-semibold text-amber-700 flex items-center gap-1.5">
                                <Clock size={13} />
                                <span>Follow-up: {formatDate((presc as any).follow_up_date)}</span>
                              </p>
                            )}

                            <div className="pt-2 border-t border-gray-50 flex items-center gap-2">
                              <button
                                onClick={() => setViewingPrescription(presc)}
                                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary text-white px-4 py-2 text-xs font-bold hover:opacity-95 transition"
                              >
                                <Eye size={14} />
                                <span>View / Print Prescription</span>
                              </button>
                              <button
                                onClick={() => {
                                  const msg = `*Doctor Prescription — ${selectedRelative.name}*\n🏥 Clinic: ${clinicName}\n📅 Date: ${formatDate(presc.created_at)}\n👨‍⚕️ Doctor: ${doctorName}\n🩺 Diagnosis: ${presc.diagnosis || 'Consultation'}\n\n— Shared via VIITSA`;
                                  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
                                }}
                                className="p-2 rounded-xl bg-green-50 hover:bg-green-100 text-green-700 border border-green-200 transition"
                                title="Share on WhatsApp"
                              >
                                <Share2 size={14} />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : activeTab === 'reports' ? (
                  <div className="space-y-3">
                    {reports.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center">
                        <FileText size={34} className="text-gray-300 mx-auto mb-2.5" />
                        <p className="text-sm font-bold text-gray-800">
                          No lab reports for {selectedRelative.name} yet
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Diagnostic and lab reports uploaded by the clinic for {selectedRelative.name} will appear here.
                        </p>
                      </div>
                    ) : (
                      reports.map((rep) => {
                        const fileUrl =
                          rep.original_file_url ||
                          (rep as any).file_url ||
                          (rep as any).download_url ||
                          (rep as any).url ||
                          '';
                        const clinicObj = rep.clinic_id ? clinicsMap.get(rep.clinic_id) : null;
                        const title =
                          rep.report_type || (rep as any).title || (rep as any).test_name || 'Diagnostic Report';
                        const repDate = (rep as any).report_date || rep.created_at;

                        return (
                          <div
                            key={rep.report_id}
                            className="bg-white rounded-2xl border border-gray-100 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <div className="h-10 w-10 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center shrink-0">
                                <FileText size={18} />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-gray-900 truncate">{title}</p>
                                <p className="text-xs text-gray-500 mt-0.5">
                                  {repDate ? formatDate(repDate) : ''}
                                  {(rep as any).category ? ` • ${(rep as any).category}` : ''}
                                  {clinicObj?.name ? ` • ${clinicObj.name}` : ''}
                                </p>
                                {isMeaningfulValue(rep.summary) && (
                                  <p className="text-xs text-gray-600 mt-1 line-clamp-2">{rep.summary}</p>
                                )}
                              </div>
                            </div>

                            {fileUrl && (
                              <div className="flex items-center gap-2 shrink-0">
                                <a
                                  href={fileUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary/10 text-primary px-3.5 py-2 text-xs font-bold hover:bg-primary/15 transition"
                                >
                                  <Eye size={14} />
                                  <span>View / Download</span>
                                </a>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  /* Bills & Invoices Tab */
                  <div className="space-y-3">
                    {invoices.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center">
                        <Receipt size={34} className="text-gray-300 mx-auto mb-2.5" />
                        <p className="text-sm font-bold text-gray-800">
                          No bills or invoices for {selectedRelative.name} yet
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Clinic invoices and payment receipts for {selectedRelative.name} will appear here.
                        </p>
                      </div>
                    ) : (
                      invoices.map((inv) => {
                        const clinicObj =
                          (inv.clinic_id ? clinicsMap.get(inv.clinic_id) : null) ||
                          (inv.clinic as Clinic | undefined);
                        const isPaid = inv.payment_status === 'paid';
                        const idKey = inv.invoice_id || inv.id || 'bill';

                        return (
                          <div
                            key={idKey}
                            className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-5 shadow-xs space-y-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-bold text-gray-900">
                                    {inv.invoice_number || 'Clinic Invoice'}
                                  </span>
                                  <span
                                    className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                      isPaid
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : 'bg-amber-50 text-amber-700'
                                    }`}
                                  >
                                    {isPaid && <CheckCircle2 size={10} />}
                                    {inv.payment_status || 'paid'}
                                  </span>
                                </div>
                                <p className="text-xs text-gray-500 mt-0.5">
                                  {formatDate(inv.visit_date || inv.created_at)}
                                  {clinicObj?.name ? ` • ${clinicObj.name}` : ''}
                                </p>
                              </div>
                              <p className="text-base font-extrabold text-gray-900">
                                {formatRs(Number(inv.total || inv.amount || 0))}
                              </p>
                            </div>

                            <div className="pt-2 border-t border-gray-50 flex flex-wrap items-center gap-2">
                              <button
                                onClick={() =>
                                  setSelectedInvoice({
                                    ...inv,
                                    clinic: clinicObj || inv.clinic,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-gray-50 hover:bg-gray-100 text-gray-800 px-3.5 py-2 text-xs font-bold transition"
                              >
                                <Eye size={14} />
                                <span>View Receipt</span>
                              </button>
                              <button
                                onClick={() => handleDownloadInvoice(inv)}
                                disabled={downloadingInvoiceId === idKey}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-700 px-3.5 py-2 text-xs font-bold transition disabled:opacity-50"
                              >
                                {downloadingInvoiceId === idKey ? (
                                  <RefreshCw size={14} className="animate-spin text-primary" />
                                ) : (
                                  <Download size={14} className="text-primary" />
                                )}
                                <span>Download PDF</span>
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* A4 Prescription Modal with Clinic Logo */}
      {viewingPrescription && selectedRelative && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/80 backdrop-blur-xs flex justify-center p-2 sm:p-4 animate-fade-in">
          <div className="relative max-w-4xl w-full my-auto">
            <PrescriptionView
              consultation={viewingPrescription}
              patient={{
                patient_id: selectedRelative.primaryId,
                name: selectedRelative.name,
                phone: selectedRelative.phone || '',
                age: selectedRelative.age ?? undefined,
                dob: selectedRelative.dob ?? undefined,
                gender: (selectedRelative.gender as any) ?? undefined,
                blood_group: selectedRelative.blood_group ?? undefined,
                address: selectedRelative.address ?? undefined,
              }}
              clinic={
                (viewingPrescription.clinic_id ? clinicsMap.get(viewingPrescription.clinic_id) : null) ||
                (viewingPrescription as any).clinic
              }
              doctor={
                (viewingPrescription.doctor_id ? doctorsMap.get(viewingPrescription.doctor_id) : null) ||
                viewingPrescription.doctor || {
                  name: viewingPrescription.doctor_name,
                  specialisation:
                    (viewingPrescription as any).doctor_specialization ||
                    (viewingPrescription as any).specialization,
                }
              }
              onClose={() => setViewingPrescription(null)}
            />
          </div>
        </div>
      )}

      {/* Official Invoice Receipt Modal */}
      {selectedInvoice && selectedRelative && (
        <Modal
          open={Boolean(selectedInvoice)}
          onClose={() => setSelectedInvoice(null)}
          title={`Invoice — ${selectedRelative.name}`}
          size="xl"
        >
          <InvoiceView
            invoice={selectedInvoice}
            clinic={
              (selectedInvoice.clinic_id ? clinicsMap.get(selectedInvoice.clinic_id) : null) ||
              (selectedInvoice.clinic as Clinic | null)
            }
            patient={
              {
                patient_id: selectedRelative.primaryId,
                name: selectedRelative.name,
                phone: selectedRelative.phone || '',
                age: selectedRelative.age ?? undefined,
                gender: selectedRelative.gender ?? undefined,
                address: selectedRelative.address ?? undefined,
              } as any
            }
            onClose={() => setSelectedInvoice(null)}
          />
        </Modal>
      )}
    </div>
  );
}
