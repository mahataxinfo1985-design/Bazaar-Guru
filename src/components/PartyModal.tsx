import React, { useEffect, useState } from 'react';
import { X, Users } from 'lucide-react';
import { Party, PartyType } from '../types';
import { INDIAN_STATES } from '../utils/gstEngine';
import { validateParty } from '../services/parties/partyService';
import { validateGstinDetails } from '../../packages/validation/index';
import { GSTRegistrationType } from '../types/workspace';
import { HierarchicalParty, PartyHierarchyKind, PartyStatus } from '../types/hierarchy';

interface PartyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (party: HierarchicalParty) => void;
  type: PartyType;
  partyToEdit?: HierarchicalParty | null;
  availableParents?: HierarchicalParty[];
}

export default function PartyModal({
  isOpen,
  onClose,
  onSave,
  type,
  partyToEdit,
  availableParents = [],
}: PartyModalProps) {
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [partyKind, setPartyKind] = useState<PartyHierarchyKind>('standalone');
  const [parentPartyId, setParentPartyId] = useState<string>('');
  const [dualRole, setDualRole] = useState(false);
  const [status, setStatus] = useState<PartyStatus>('active');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');
  const [registrationType, setRegistrationType] = useState<GSTRegistrationType>('regular');
  const [creditLimit, setCreditLimit] = useState<number>(0);
  const [creditPeriodDays, setCreditPeriodDays] = useState<number>(30);
  const [state, setState] = useState('Maharashtra');
  const [billingAddress, setBillingAddress] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [sameAsBilling, setSameAsBilling] = useState(true);
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [openingBalanceType, setOpeningBalanceType] = useState<'debit' | 'credit'>('debit');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    if (partyToEdit) {
      setName(partyToEdit.name || '');
      setLegalName(partyToEdit.legalName || '');
      setDisplayName(partyToEdit.displayName || '');
      setPartyKind(
        partyToEdit.parentPartyId
          ? 'child_entity'
          : partyToEdit.partyKind || 'standalone'
      );
      setParentPartyId(partyToEdit.parentPartyId || '');
      setDualRole(Boolean(partyToEdit.dualRole));
      setStatus(partyToEdit.status || 'active');
      setPhone(partyToEdit.phone || '');
      setEmail(partyToEdit.email || '');
      setGstin(partyToEdit.gstin || '');
      setPan(partyToEdit.pan || '');
      setRegistrationType(partyToEdit.registrationType || (partyToEdit.gstin ? 'regular' : 'unregistered'));
      setCreditLimit(partyToEdit.creditLimit || 0);
      setCreditPeriodDays(partyToEdit.creditPeriodDays ?? 30);
      setState(partyToEdit.state || 'Maharashtra');
      setBillingAddress(partyToEdit.billingAddress || '');
      setShippingAddress(partyToEdit.shippingAddress || '');
      setSameAsBilling(!partyToEdit.shippingAddress || partyToEdit.shippingAddress === partyToEdit.billingAddress);
      setOpeningBalance(partyToEdit.openingBalance || 0);
      setOpeningBalanceType(partyToEdit.openingBalanceType || 'debit');
      setError('');
    } else {
      setName('');
      setLegalName('');
      setDisplayName('');
      setPartyKind('standalone');
      setParentPartyId('');
      setDualRole(false);
      setStatus('active');
      setPhone('');
      setEmail('');
      setGstin('');
      setPan('');
      setRegistrationType('regular');
      setCreditLimit(0);
      setCreditPeriodDays(30);
      setState('Maharashtra');
      setBillingAddress('');
      setShippingAddress('');
      setSameAsBilling(true);
      setOpeningBalance(0);
      setOpeningBalanceType('debit');
      setError('');
    }
  }, [isOpen, partyToEdit]);

  if (!isOpen) return null;

  const eligibleParents = availableParents.filter(
    (p) =>
      p.id !== partyToEdit?.id &&
      !p.parentPartyId &&
      p.status !== 'inactive'
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (partyKind === 'child_entity' && !parentPartyId) {
      return setError('Select a parent customer for this child customer entity.');
    }

    const resolvedKind: PartyHierarchyKind =
      parentPartyId ? 'child_entity' : partyKind === 'parent_group' ? 'parent_group' : 'standalone';

    const newParty: HierarchicalParty = {
      id: partyToEdit?.id || `party_${Date.now()}`,
      name: name.trim(),
      legalName: legalName.trim() || undefined,
      displayName: displayName.trim() || undefined,
      partyKind: resolvedKind,
      parentPartyId: resolvedKind === 'child_entity' ? parentPartyId : null,
      dualRole,
      status,
      isActive: status === 'active',
      phone: phone.trim(),
      email: email.trim() || undefined,
      gstin: gstin.trim().toUpperCase() || undefined,
      pan: pan.trim().toUpperCase() || undefined,
      registrationType,
      creditLimit: creditLimit > 0 ? creditLimit : undefined,
      creditPeriodDays: creditPeriodDays > 0 ? creditPeriodDays : undefined,
      billingAddress: billingAddress.trim(),
      shippingAddress: (sameAsBilling ? billingAddress.trim() : shippingAddress.trim()) || undefined,
      state,
      outstandingBalance: partyToEdit
        ? partyToEdit.outstandingBalance
        : openingBalanceType === 'debit'
        ? openingBalance
        : -openingBalance,
      openingBalance,
      openingBalanceType,
      type,
    };

    const validation = validateParty(newParty);
    if (!validation.isValid) {
      return setError(validation.errors.join('; '));
    }

    onSave(newParty);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-xl bg-white shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 border border-[#E8DFCF]">
        {/* Header */}
        <div className="flex items-center justify-between bg-[#FFFBF3] px-6 py-4 border-b border-[#E8DFCF]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30">
              <Users size={18} />
            </div>
            <h2 className="text-base font-bold text-[#12263A]">
              {partyToEdit ? 'Edit' : 'Add New'} {type === 'customer' ? 'Customer' : 'Supplier'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#3E5368] hover:bg-[#EAF5FD] hover:text-[#12263A] transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-600 border border-red-100">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Name */}
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Party / Business Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Reliance Retail Ltd."
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Legal & Display Name */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Legal Entity Name
              </label>
              <input
                type="text"
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder="Registered legal name (optional)"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Display / Trade Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Short display name (optional)"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Customer Hierarchy Relationship */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Entity Hierarchy Role
              </label>
              <select
                value={partyKind}
                onChange={(e) => {
                  const val = e.target.value as PartyHierarchyKind;
                  setPartyKind(val);
                  if (val !== 'child_entity') setParentPartyId('');
                }}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
              >
                <option value="standalone">Standalone Customer</option>
                <option value="parent_group">Parent Customer (Group Head)</option>
                <option value="child_entity">Child Customer (Linked Entity)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Status & Dual Role
              </label>
              <div className="flex items-center gap-3">
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as PartyStatus)}
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
                <label className="flex items-center gap-1.5 text-xs text-slate-600 font-medium cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={dualRole}
                    onChange={(e) => setDualRole(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4"
                  />
                  Also Supplier
                </label>
              </div>
            </div>

            {partyKind === 'child_entity' && (
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Parent Customer <span className="text-red-500">*</span>
                </label>
                <select
                  value={parentPartyId}
                  onChange={(e) => setParentPartyId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
                >
                  <option value="">-- Select Parent Customer --</option>
                  {eligibleParents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.gstin ? `(${p.gstin})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Phone */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Phone Number <span className="text-red-500">*</span>
              </label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden font-mono"
              />
            </div>

            {/* Email */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="billing@company.com"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* GSTIN */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                GSTIN (15 Digits)
              </label>
              <input
                type="text"
                maxLength={15}
                value={gstin}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setGstin(val);
                  if (val.length >= 12) {
                    setPan(val.substring(2, 12));
                  }
                  const det = validateGstinDetails(val, { required: false, strictChecksum: false });
                  if (det.stateName) setState(det.stateName);
                }}
                placeholder="27AAAAA1111A1Z1"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden font-mono uppercase"
              />
              {gstin.trim().length > 0 && (() => {
                const det = validateGstinDetails(gstin, { required: false, strictChecksum: false });
                if (!det.valid) {
                  return <p className="mt-1 text-[11px] font-medium text-red-600">{det.error}</p>;
                }
                return (
                  <p className={`mt-1 text-[11px] font-medium ${det.checksumValid ? 'text-[#1E8E5A]' : 'text-amber-600'}`}>
                    {det.checksumValid
                      ? `Offline format & Mod-36 checksum valid (${det.stateCode} - ${det.stateName})`
                      : `Format valid (${det.stateCode} - ${det.stateName}); checksum expected '${det.expectedCheckDigit}'`}
                  </p>
                );
              })()}
            </div>

            {/* PAN */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                PAN (10 Digits)
              </label>
              <input
                type="text"
                maxLength={10}
                value={pan}
                onChange={(e) => setPan(e.target.value.toUpperCase())}
                placeholder="AAAAA1111A"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden font-mono uppercase"
              />
            </div>

            {/* GST Registration Type */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Tax Registration Type
              </label>
              <select
                value={registrationType}
                onChange={(e) => setRegistrationType(e.target.value as GSTRegistrationType)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
              >
                <option value="regular">Regular Taxpayer</option>
                <option value="composition">Composition Scheme</option>
                <option value="unregistered">Unregistered Business</option>
                <option value="consumer">Consumer (B2C)</option>
                <option value="sez">Special Economic Zone (SEZ)</option>
              </select>
            </div>

            {/* State */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                State (Place of Supply) <span className="text-red-500">*</span>
              </label>
              <select
                value={state}
                onChange={(e) => setState(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white"
              >
                {INDIAN_STATES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {/* Credit Limit */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Credit Limit (₹)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={creditLimit || ''}
                onChange={(e) => setCreditLimit(parseFloat(e.target.value) || 0)}
                placeholder="0 (Unlimited if 0)"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Credit Period Days */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Credit Period (Days)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={creditPeriodDays || ''}
                onChange={(e) => setCreditPeriodDays(parseInt(e.target.value, 10) || 0)}
                placeholder="30"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Opening Balance */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Opening Balance (₹)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={openingBalance || ''}
                onChange={(e) => setOpeningBalance(parseFloat(e.target.value) || 0)}
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-hidden"
              />
            </div>

            {/* Opening Balance Type */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Balance Type
              </label>
              <select
                value={openingBalanceType}
                onChange={(e) => setOpeningBalanceType(e.target.value as any)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden bg-white font-medium"
              >
                <option value="debit">{type === 'customer' ? 'Debit (Customer owes you)' : 'Debit (Advance paid to supplier)'}</option>
                <option value="credit">{type === 'customer' ? 'Credit (Advance received from customer)' : 'Credit (You owe supplier)'}</option>
              </select>
            </div>

            {/* Billing Address */}
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Billing Address <span className="text-red-500">*</span>
              </label>
              <textarea
                required
                rows={2}
                value={billingAddress}
                onChange={(e) => setBillingAddress(e.target.value)}
                placeholder="Street address, City, Pincode"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden resize-none"
              />
            </div>

            {/* Shipping Address Checkbox */}
            <div className="md:col-span-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sameAsBilling}
                  onChange={(e) => setSameAsBilling(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4"
                />
                <span className="text-xs text-slate-600 font-medium">Shipping address is same as billing address</span>
              </label>
            </div>

            {/* Separate Shipping Address */}
            {!sameAsBilling && (
              <div className="md:col-span-2 animate-in fade-in duration-150">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Shipping Address
                </label>
                <textarea
                  rows={2}
                  value={shippingAddress}
                  onChange={(e) => setShippingAddress(e.target.value)}
                  placeholder="Shipping destination / Warehouse address"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-hidden resize-none"
                />
              </div>
            )}
          </div>

          <div className="flex gap-2.5 pt-3.5 border-t border-[#E8DFCF]">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-lg border border-[#E8DFCF] py-2.5 text-xs font-semibold text-[#3E5368] hover:bg-[#FFFBF3] transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] py-2.5 text-xs font-semibold text-white shadow-2xs transition cursor-pointer"
            >
              Save {type === 'customer' ? 'Customer' : 'Supplier'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
