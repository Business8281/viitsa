import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, UserPlus, Phone, Droplet, AlertCircle, FileText, ChevronRight } from 'lucide-react';
import { db } from '../lib/firebase';
import { collection, addDoc, doc, updateDoc, query as fbQuery, where, getDocs, limit } from 'firebase/firestore';
import { useAuth } from '../lib/auth';
import { useClinicData } from '../lib/useClinicData';
import { useToast } from '../lib/toast';
import { Modal } from '../components/Modal';
import { EmptyState, Loading, SectionHeader, Avatar } from '../components/ui';
import { formatDate, calculateAge, formatDobForInput, localDateISO } from '../lib/format';
import type { Patient } from '../lib/types';
import { PatientDetailModal } from '../components/PatientDetailModal';

const CHRONIC = ['Diabetes', 'Hypertension', 'Heart disease', 'Asthma', 'Other'];

export function PatientsScreen() {
  const { clinic } = useAuth();
  const { patients, subPatients, loading, refresh } = useClinicData();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Patient | null>(null);
  const filtered = useMemo(() => {
    if (!query) return patients;
    const q = query.toLowerCase();
    return patients.filter(
      (p) => (p.name || '').toLowerCase().includes(q) || p.phone?.includes(q) || p.email?.toLowerCase().includes(q),
    );
  }, [patients, query]);



  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink">Patients</h1>
          <p className="text-sm text-ink-muted">Search and register patients ({patients.length} total)</p>
        </div>
        <button onClick={() => setOpen(true)} className="btn-primary">
          <UserPlus size={16} />
          Register patient
        </button>
      </div>

      <div className="card">
        <div className="relative mb-4">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="input pl-9"
            placeholder="Search by name, phone, or email…"
          />
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<UserPlus size={18} />}
            title="No patients found"
            description={query ? 'Try a different search term.' : 'Click "Register patient" to add the first one.'}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {filtered.map((p) => (
              <button
                key={p.patient_id}
                onClick={() => setSelected(p)}
                className="text-left rounded-xl border border-black/5 p-4 hover:border-primary/30 hover:shadow-card transition group"
              >
                <div className="flex items-center gap-3 mb-3">
                  <Avatar name={p.name} size={40} color="#0F6E56" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-ink truncate">{p.name}</p>
                      {p.status === 'left' && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700 whitespace-nowrap">
                          Left Clinic
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted">
                      {p.age ?? (p.dob ? calculateAge(p.dob) : '—')} yrs{p.dob ? ` · DOB: ${formatDate(p.dob)}` : ''} · {p.gender ?? '—'}
                    </p>
                  </div>
                  <ChevronRight size={16} className="text-ink-subtle opacity-0 group-hover:opacity-100" />
                </div>
                <div className="space-y-1 text-xs">
                  <p className="flex items-center gap-1.5 text-ink-muted">
                    <Phone size={11} /> {p.phone ?? 'No phone'}
                  </p>
                  <p className="flex items-center gap-1.5 text-ink-muted">
                    <Droplet size={11} /> {p.blood_group ?? 'Unknown'}
                  </p>
                  {p.chronic_conditions && p.chronic_conditions !== 'None' && (
                    <p className="flex items-center gap-1.5 text-warning">
                      <AlertCircle size={11} /> {p.chronic_conditions}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {subPatients.length > 0 && (
        <div className="card p-4 mt-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-ink">Relatives / Sub-Patients ({subPatients.length})</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {subPatients
              .filter(sp => {
                const q = query.trim().toLowerCase();
                if (!q) return true;
                return (sp.name || '').toLowerCase().includes(q) || (sp.phone || '').includes(q);
              })
              .map((sp: any) => {
                const cleanSpPhone = (sp.parent_phone || sp.phone || '').replace(/\D/g, '').slice(-10);
                const matchedPrimary = patients.find(
                  p =>
                    (sp.parent_patient_id && p.patient_id === sp.parent_patient_id) ||
                    (cleanSpPhone && (p.phone || '').replace(/\D/g, '').slice(-10) === cleanSpPhone)
                );
                const resolvedParentName = sp.parent_name || matchedPrimary?.name || '';
                return (
                <button
                  key={sp.patient_id || sp.id}
                  onClick={() => setSelected({ ...sp, id: sp.patient_id || sp.id, patient_id: sp.patient_id || sp.id, is_relative: true, parent_name: resolvedParentName } as unknown as Patient)}
                  className="text-left rounded-lg border border-black/10 p-4 hover:border-primary/40 hover:bg-primary-soft/20 transition"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar name={sp.name || 'Relative'} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink truncate">{sp.name}</p>
                        <p className="text-xs text-ink-muted capitalize">
                          {sp.relationship || 'Relative'} {sp.age ? `· ${sp.age} yrs` : ''} {sp.gender ? `· ${sp.gender}` : ''}
                        </p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 capitalize shrink-0">
                      {sp.is_emergency ? 'Emergency' : (sp.relationship || 'Relative')}
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-ink-muted">
                    <p className="flex items-center gap-1.5"><Phone size={12} /> {sp.phone || sp.parent_phone}</p>
                    {resolvedParentName && <p className="text-[11px] text-slate-500">Primary: <span className="font-semibold text-slate-700">{resolvedParentName}</span></p>}
                    {sp.blood_group && <p className="flex items-center gap-1.5"><Droplet size={12} /> {sp.blood_group}</p>}
                  </div>
                </button>
                );
              })}
          </div>
        </div>
      )}

      <PatientFormModal
        open={open}
        onClose={() => setOpen(false)}
        onSaved={() => {
          void refresh();
          setOpen(false);
        }}
        clinicId={clinic?.clinic_id ?? ''}
      />

      <PatientDetailModal patient={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

const EMPTY_FORM = {
  name: '',
  dob: '',
  age: '',
  gender: 'Male' as 'Male' | 'Female' | 'Other',
  phone: '',
  email: '',
  blood_group: 'O+',
  address: '',
  allergies: 'None',
  chronic: [] as string[],
  chronic_other: '',
  emergency_name: '',
  emergency_phone: '',
  terms: false,
};

function PatientFormModal({
  open,
  onClose,
  onSaved,
  clinicId,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  clinicId: string;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState(EMPTY_FORM);
  const [regMode, setRegMode] = useState<'self' | 'relative'>('self');
  const [primaryPatient, setPrimaryPatient] = useState<any | null>(null);
  const [existingRelatives, setExistingRelatives] = useState<any[]>([]);
  const [selectedRelativeId, setSelectedRelativeId] = useState<string>('new');
  const [relationship, setRelationship] = useState<string>('parent');
  const [relForm, setRelForm] = useState({ name: '', dob: '', age: '', gender: 'Male' as 'Male' | 'Female' | 'Other', blood_group: 'O+' });
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (!open) {
      setForm(EMPTY_FORM);
      setRegMode('self');
      setPrimaryPatient(null);
      setExistingRelatives([]);
      setSelectedRelativeId('new');
      setRelationship('parent');
      setRelForm({ name: '', dob: '', age: '', gender: 'Male', blood_group: 'O+' });
    }
  }, [open]);
  const [saving, setSaving] = useState(false);

  const reset = () => setForm(EMPTY_FORM);

  const lookupByPhone = async (rawPhone: string) => {
    const digits = rawPhone.replace(/\D/g, '').slice(-10);
    if (digits.length !== 10) return;
    try {
      const candidates = [digits, `+91${digits}`, `91${digits}`];
      const [pSnap, paSnap, subSnap] = await Promise.all([
        getDocs(fbQuery(collection(db, 'patients'), where('phone', 'in', candidates), limit(10))),
        getDocs(fbQuery(collection(db, 'patient_accounts'), where('phone', 'in', candidates), limit(5))),
        getDocs(fbQuery(collection(db, 'sub_patients'), where('parent_phone', 'in', candidates), limit(20))).catch(() => ({ docs: [] as any[] })),
      ]);
      const allMatches = [...pSnap.docs.map(d => ({ id: d.id, ...d.data() })), ...paSnap.docs.map(d => ({ id: d.id, ...d.data() }))];
      const found: any = allMatches.length > 0 ? Object.assign({}, ...allMatches) : null;
      if (found && openRef.current) {
        setPrimaryPatient(found);
        setExistingRelatives(subSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        const dobFormatted = found.dob ? formatDobForInput(found.dob) : '';
        const computedAge = found.age !== undefined && found.age !== null
          ? String(found.age)
          : (found.dob ? String(calculateAge(found.dob) ?? '') : '');
        const rawChronic: string[] = Array.isArray(found.chronic_conditions) ? found.chronic_conditions : [];
        const matchedChronic = rawChronic.filter((c) => CHRONIC.includes(c));
        const otherChronic = rawChronic.filter((c) => !CHRONIC.includes(c));
        if (otherChronic.length > 0 && !matchedChronic.includes('Other')) matchedChronic.push('Other');

        setForm((f) => ({
          ...f,
          name: found.name || found.full_name || f.name,
          gender: found.gender || f.gender,
          dob: dobFormatted || f.dob,
          age: computedAge || f.age,
          email: found.email || f.email,
          blood_group: found.blood_group || f.blood_group,
          address: found.address || f.address,
          allergies: Array.isArray(found.allergies) ? found.allergies.join(', ') : (found.allergies || f.allergies),
          chronic: matchedChronic.length > 0 ? matchedChronic : f.chronic,
          chronic_other: otherChronic.length > 0 ? otherChronic.join(', ') : f.chronic_other,
          emergency_name: found.emergency_contact || found.emergency_name || f.emergency_name,
          emergency_phone: found.emergency_phone || f.emergency_phone,
        }));
        toast('Existing patient found — details auto-filled.', 'info');
      }
    } catch (err) {
      console.warn('Phone lookup failed:', err);
    }
  };

  const handleDobChange = (dobVal: string) => {
    let calculatedAge = form.age;
    if (dobVal) {
      const computed = calculateAge(dobVal);
      if (computed !== null) calculatedAge = String(computed);
    }
    setForm((f) => ({ ...f, dob: dobVal, age: calculatedAge }));
  };

  const handleAgeChange = (ageVal: string) => {
    const cleanAge = ageVal.replace(/\D/g, '').slice(0, 3);
    const num = parseInt(cleanAge, 10);
    let newDob = form.dob;
    if (!form.dob && !isNaN(num) && num >= 0 && num <= 125) {
      const approxYear = new Date().getFullYear() - num;
      newDob = `${approxYear}-01-01`;
    }
    setForm((f) => ({ ...f, age: cleanAge, dob: newDob }));
  };

  const toggleChronic = (c: string) => {
    setForm((f) => ({
      ...f,
      chronic: f.chronic.includes(c) ? f.chronic.filter((x) => x !== c) : [...f.chronic, c],
    }));
  };

  const buildConditions = () => {
    const list = [...form.chronic];
    if (list.includes('Other') && form.chronic_other) {
      list[list.indexOf('Other')] = form.chronic_other.trim();
    } else if (list.includes('Other')) {
      list.splice(list.indexOf('Other'), 1);
    }
    return list.length ? list.join(', ') : 'None';
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regMode === 'relative' && primaryPatient) {
      if (!relForm.name.trim() || !form.phone.trim()) {
        toast('Relative name and phone are required.', 'error');
        return;
      }
      if (relForm.dob) {
        const yr = parseInt(relForm.dob.split('-')[0], 10);
        if ((!isNaN(yr) && yr < 1900) || relForm.dob > localDateISO(new Date())) {
          toast('Please enter a valid relative birth year (1900–present).', 'error');
          return;
        }
      }
      setSaving(true);
      try {
        const relPayload = {
          clinic_id: clinicId,
          parent_patient_id: primaryPatient.patient_id || primaryPatient.id || '',
          parent_name: primaryPatient.name || primaryPatient.full_name || '',
          parent_phone: form.phone.trim(),
          phone: form.phone.trim(),
          name: relForm.name.trim(),
          dob: relForm.dob || null,
          age: relForm.age ? parseInt(relForm.age, 10) : null,
          gender: relForm.gender,
          blood_group: relForm.blood_group,
          address: primaryPatient.address || null,
          relationship,
          is_relative: true,
          is_emergency: relationship === 'friend',
        };
        if (selectedRelativeId && selectedRelativeId !== 'new') {
          await updateDoc(doc(db, 'sub_patients', selectedRelativeId), relPayload);
        } else {
          await addDoc(collection(db, 'sub_patients'), {
            ...relPayload,
            created_at: new Date().toISOString(),
          });
        }
      } catch (error) {
        setSaving(false);
        toast('Unable to save relative. Please try again.', 'error');
        return;
      }
      setSaving(false);
      toast(selectedRelativeId !== 'new' ? 'Relative updated.' : 'Relative registered under patient.', 'success');
      onSaved();
      onClose();
      return;
    }
    if (!form.name.trim() || !form.phone.trim()) {
      toast('Name and phone are required.', 'error');
      return;
    }
    setSaving(true);
    const conditions = buildConditions();
    const payload = {
      clinic_id: clinicId,
      name: form.name.trim(),
      dob: form.dob || null,
      age: form.age ? parseInt(form.age, 10) : null,
      gender: form.gender,
      phone: form.phone.trim(),
      email: form.email.trim() || null,
      blood_group: form.blood_group,
      address: form.address.trim() || null,
      allergies: form.allergies.trim() || 'None',
      chronic_conditions: conditions,
      emergency_contact_name: form.emergency_name.trim() || null,
      emergency_contact_phone: form.emergency_phone.trim() || null,
    };
    try {
      if (regMode === 'relative' && primaryPatient) {
        await addDoc(collection(db, 'sub_patients'), {
          ...payload,
          parent_patient_id: primaryPatient.patient_id || primaryPatient.id || '',
          parent_phone: form.phone.trim(),
          relationship,
          is_relative: true,
          is_emergency: relationship === 'friend',
          created_at: new Date().toISOString(),
        });
      } else {
        await addDoc(collection(db, 'patients'), payload);
      }
    } catch (error) {
      setSaving(false);
      toast('Unable to register patient. Please try again.', 'error');
      return;
    }
    setSaving(false);
    toast(`${payload.name} registered successfully.`, 'success');
    reset();
    onSaved();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Register new patient"
      subtitle="All fields marked * are required"
      size="lg"
      footer={
        <>
          <button type="button" onClick={onClose} className="btn-ghost">
            Cancel
          </button>
          <button type="submit" form="patient-form" disabled={saving} className="btn-primary">
            {saving ? 'Saving…' : 'Save patient'}
          </button>
        </>
      }
    >
      <form id="patient-form" onSubmit={submit} className="space-y-5">
        {primaryPatient && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700">Registering for:</span>
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="radio"
                    name="regMode"
                    checked={regMode === 'self'}
                    onChange={() => {
                      setRegMode('self');
                      lookupByPhone(form.phone);
                    }}
                  />
                  Self ({primaryPatient.name || primaryPatient.full_name || 'Primary'})
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="radio"
                    name="regMode"
                    checked={regMode === 'relative'}
                    onChange={() => {
                      setRegMode('relative');
                      setSelectedRelativeId('new');
                      setRelForm({ name: '', dob: '', age: '', gender: 'Male', blood_group: 'O+' });
                    }}
                  />
                  Relative / Family
                </label>
              </div>
            </div>

            {regMode === 'relative' && (
              <div className="space-y-3 pt-2.5 border-t border-slate-200/80">
                {existingRelatives.length > 0 && (
                  <div>
                    <p className="text-[11px] font-semibold text-slate-500 mb-1.5">Existing relatives on this number:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {existingRelatives.map(rel => (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => {
                            setSelectedRelativeId(rel.id);
                            setRelationship(rel.relationship || 'parent');
                            setRelForm({
                              name: rel.name || '',
                              dob: rel.dob ? formatDobForInput(rel.dob) : '',
                              age: rel.age ? String(rel.age) : '',
                              gender: rel.gender || 'Male',
                              blood_group: rel.blood_group || 'O+',
                            });
                          }}
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                            selectedRelativeId === rel.id
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {rel.name} ({rel.relationship || 'relative'})
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRelativeId('new');
                          setRelForm({ name: '', dob: '', age: '', gender: 'Male', blood_group: 'O+' });
                        }}
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                          selectedRelativeId === 'new'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        + Add New Relative
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label">Relative Full Name *</label>
                    <input
                      className="input bg-white"
                      value={relForm.name}
                      onChange={e => setRelForm(r => ({ ...r, name: e.target.value }))}
                      placeholder="e.g. Suresh Kumar"
                    />
                  </div>
                  <div>
                    <label className="label">Relationship</label>
                    <select className="input bg-white" value={relationship} onChange={e => setRelationship(e.target.value)}>
                      <option value="parent">Parent</option>
                      <option value="child">Child</option>
                      <option value="spouse">Spouse</option>
                      <option value="friend">Friend (Emergency)</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">Relative Date of Birth (DOB)</label>
                    <input
                      type="date"
                      className="input bg-white"
                      min="1900-01-01"
                      max={localDateISO(new Date())}
                      value={relForm.dob}
                      onChange={e => {
                        const val = e.target.value;
                        const computed = val ? calculateAge(val) : null;
                        setRelForm(r => ({ ...r, dob: val, age: computed !== null ? String(computed) : r.age }));
                      }}
                    />
                    {relForm.dob && (() => {
                      const yr = parseInt(relForm.dob.split('-')[0], 10);
                      const isFuture = relForm.dob > localDateISO(new Date());
                      if ((!isNaN(yr) && yr < 1900) || isFuture) {
                        return <p className="text-[11px] text-amber-600 font-medium mt-1">Please enter a valid birth year (1900–present).</p>;
                      }
                      return null;
                    })()}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="label">Age <span className="text-[10px] text-emerald-600 font-normal">(Auto)</span></label>
                      <input className="input bg-slate-100 text-slate-500 font-semibold cursor-not-allowed" value={relForm.age ? `${relForm.age} yrs` : '—'} disabled tabIndex={-1} />
                    </div>
                    <div>
                      <label className="label">Gender</label>
                      <select className="input bg-white" value={relForm.gender} onChange={e => setRelForm(r => ({ ...r, gender: e.target.value as any }))}>
                        <option>Male</option>
                        <option>Female</option>
                        <option>Other</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        {regMode === 'self' && (
          <>
            <div>
              <SectionHeader title="Personal details" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Phone *</label>
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                className="input"
                value={form.phone}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                  setForm({ ...form, phone: val });
                  if (val.length === 10) {
                    lookupByPhone(val);
                  }
                }}
                onBlur={(e) => lookupByPhone(e.target.value)}
                placeholder="10-digit mobile number"
              />
              {form.phone.length > 0 && form.phone.length < 10 && (
                <p className="text-[11px] text-amber-600 font-medium mt-1">Enter a valid 10-digit mobile number.</p>
              )}
            </div>
            <div>
              <label className="label">Full name *</label>
              <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Ravi Kumar" />
            </div>
            <div>
              <label className="label">Date of Birth (DOB)</label>
              <input
                type="date"
                className="input"
                min="1900-01-01"
                max={localDateISO(new Date())}
                value={form.dob}
                onChange={(e) => handleDobChange(e.target.value)}
              />
              {form.dob && (() => {
                const yr = parseInt(form.dob.split('-')[0], 10);
                const isFuture = form.dob > localDateISO(new Date());
                if ((!isNaN(yr) && yr < 1900) || isFuture) {
                  return <p className="text-[11px] text-amber-600 font-medium mt-1">Please enter a valid birth year (1900–present).</p>;
                }
                return null;
              })()}
            </div>
            <div>
              <label className="label">
                Age {form.dob && <span className="text-[10px] text-teal-700 font-normal">(Auto-calculated)</span>}
              </label>
              <input
                type="text"
                disabled
                readOnly
                tabIndex={-1}
                className="input font-mono bg-slate-100 text-slate-700 font-semibold cursor-not-allowed select-none border-slate-200"
                placeholder="Computed from DOB"
                value={form.age ? `${form.age} yrs` : '—'}
              />
            </div>
            <div>
              <label className="label">Gender</label>
              <select className="select" value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value as 'Male' | 'Female' | 'Other' })}>
                <option>Male</option>
                <option>Female</option>
                <option>Other</option>
              </select>
            </div>
            <div>
              <label className="label">Email (optional)</label>
              <input type="email" className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="patient@email.com" />
            </div>
            <div>
              <label className="label">Blood group</label>
              <select className="select" value={form.blood_group} onChange={(e) => setForm({ ...form, blood_group: e.target.value })}>
                {['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'Unknown'].map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label">Address</label>
              <input className="input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="House no, area, city" />
            </div>
          </div>
        </div>

        <div>
          <SectionHeader title="Medical history" />
          <div className="space-y-3">
            <div>
              <label className="label">Allergies</label>
              <input className="input" value={form.allergies} onChange={(e) => setForm({ ...form, allergies: e.target.value })} placeholder="e.g. Penicillin, Sulfa drugs — or 'None'" />
            </div>
            <div>
              <label className="label">Chronic conditions</label>
              <div className="flex flex-wrap gap-2">
                {CHRONIC.map((c) => {
                  const active = form.chronic.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => toggleChronic(c)}
                      className={`rounded-full px-3 py-1.5 text-xs font-medium border transition ${
                        active ? 'bg-primary border-primary text-white' : 'border-ink-subtle/30 text-ink-muted hover:border-primary/50'
                      }`}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
              {form.chronic.includes('Other') && (
                <input className="input mt-2" value={form.chronic_other} onChange={(e) => setForm({ ...form, chronic_other: e.target.value })} placeholder="Specify other condition" />
              )}
            </div>
          </div>
        </div>

        <div>
          <SectionHeader title="Emergency contact" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Contact name</label>
              <input className="input" value={form.emergency_name} onChange={(e) => setForm({ ...form, emergency_name: e.target.value })} />
            </div>
            <div>
              <label className="label">Contact phone</label>
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                className="input"
                value={form.emergency_phone}
                onChange={(e) => setForm({ ...form, emergency_phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                placeholder="10-digit mobile number"
              />
            </div>
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-ink-muted rounded-lg bg-primary-50/50 p-3 cursor-pointer">
          <input
            type="checkbox"
            checked={form.terms}
            onChange={(e) => setForm({ ...form, terms: e.target.checked })}
            className="mt-0.5 accent-primary"
          />
          <span>
            I confirm that the patient has consented to share medical information with this clinic for the
            purpose of treatment, and that the data will be stored securely within the clinic's system only.
          </span>
        </label>
          </>
        )}
      </form>
    </Modal>
  );
}
