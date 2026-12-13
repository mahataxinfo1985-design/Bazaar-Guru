import React, { useState, useEffect, useRef } from 'react';
import { Search, CheckCircle2, AlertCircle, Loader2, ChevronDown } from 'lucide-react';
import {
  searchHsnViaBackend,
  validateHsnViaBackend,
  HsnSearchItem,
  HsnValidationResponse,
} from '../../services/hsn/hsnClientService';

interface HsnSelectorProps {
  value: string;
  onChange: (code: string, validation?: HsnValidationResponse) => void;
  asOfDate?: string;
  required?: boolean;
  compact?: boolean;
  placeholder?: string;
}

export default function HsnSelector({
  value,
  onChange,
  asOfDate,
  required = true,
  compact = false,
  placeholder = 'Search HSN/SAC code, description, or chapter...',
}: HsnSelectorProps) {
  const [query, setQuery] = useState(value || '');
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [results, setResults] = useState<HsnSearchItem[]>([]);
  const [validation, setValidation] = useState<HsnValidationResponse | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value || '');
  }, [value]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Debounced backend validation whenever value changes
  useEffect(() => {
    const clean = (value || '').trim();
    if (!clean) {
      setValidation(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await validateHsnViaBackend(clean, asOfDate);
        setValidation(res);
      } catch {
        setValidation(null);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [value, asOfDate]);

  // Debounced search when typing inside dropdown
  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(async () => {
      setIsLoading(true);
      try {
        const data = await searchHsnViaBackend({ q: query, limit: 20 });
        setResults(data.results || []);
      } catch {
        setResults([]);
      } finally {
        setIsLoading(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [query, isOpen]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    setQuery(nextVal);
    setIsOpen(true);
    // Pass normalized code upstream (digits only if numeric code, else keep search text for validation/lookup)
    onChange(nextVal.trim());
  };

  const handleSelectItem = async (item: HsnSearchItem) => {
    setQuery(item.code);
    setIsOpen(false);
    const val: HsnValidationResponse = {
      valid: item.isActive,
      code: item.code,
      codeType: item.codeType,
      description: item.description,
      chapter: item.chapter,
      heading: item.heading,
      subheading: item.subheading,
      tariffItem: item.tariffItem,
      datasetVersion: item.datasetVersion,
    };
    setValidation(val);
    onChange(item.code, val);
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        <Search size={13} className="absolute left-2.5 text-[#3E5368] pointer-events-none" />
        <input
          type="text"
          value={query}
          required={required}
          onFocus={() => setIsOpen(true)}
          onChange={handleInputChange}
          placeholder={placeholder}
          className={`w-full rounded-lg border font-mono ${
            compact ? 'h-9 pl-7 pr-8 text-[12px]' : 'h-10 pl-8 pr-9 text-sm'
          } ${
            validation
              ? validation.valid
                ? 'border-[#1E8E5A]/60 bg-white text-[#12263A]'
                : 'border-[#C23B3B] bg-[#FDECEC]/30 text-[#C23B3B]'
              : 'border-[#E8DFCF] bg-white text-[#12263A]'
          } focus:border-[#1F86CC] focus:outline-hidden`}
        />
        <button
          type="button"
          onClick={() => setIsOpen(prev => !prev)}
          className="absolute right-2 text-[#3E5368] hover:text-[#12263A] cursor-pointer"
          title="Browse HSN/SAC Master"
        >
          {isLoading ? <Loader2 size={14} className="animate-spin" /> : <ChevronDown size={14} />}
        </button>
      </div>

      {/* Validation Status Line */}
      {validation && (
        <div
          className={`mt-1 flex items-start gap-1 text-[11px] leading-tight ${
            validation.valid ? 'text-[#1E8E5A]' : 'text-[#C23B3B] font-medium'
          }`}
        >
          {validation.valid ? (
            <>
              <CheckCircle2 size={12} className="shrink-0 mt-0.5" />
              <span>
                <strong>{validation.codeType || 'HSN'} {validation.code}</strong>
                {validation.chapter ? ` (Ch. ${validation.chapter}${validation.heading ? ` / Hdg. ${validation.heading}` : ''})` : ''}
                : {validation.description}
              </span>
            </>
          ) : (
            <>
              <AlertCircle size={12} className="shrink-0 mt-0.5" />
              <span>{validation.error || 'This HSN code does not exist in the HSN master. Please enter a valid HSN code.'}</span>
            </>
          )}
        </div>
      )}

      {/* Searchable Master Dropdown */}
      {isOpen && (
        <div className="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-[#E8DFCF] bg-white shadow-xl">
          <div className="sticky top-0 bg-[#FFFBF3] px-3 py-1.5 border-b border-[#E8DFCF] flex items-center justify-between text-[10px] font-semibold text-[#3E5368]">
            <span>HSN / SAC Master Lookup</span>
            <span>Search by code, chapter, or description</span>
          </div>

          {isLoading && results.length === 0 ? (
            <div className="p-3 text-center text-xs text-[#3E5368]">Searching HSN master...</div>
          ) : results.length === 0 ? (
            <div className="p-3 text-center text-xs text-[#3E5368]">
              No matching HSN/SAC code found in the authoritative HSN master.
            </div>
          ) : (
            <ul className="divide-y divide-[#E8DFCF]/60">
              {results.map(item => (
                <li key={item.code}>
                  <button
                    type="button"
                    onClick={() => handleSelectItem(item)}
                    className="w-full text-left px-3 py-2 hover:bg-[#EAF5FD] transition flex items-start justify-between gap-2 cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-xs text-[#1F86CC]">
                          {item.code}
                        </span>
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-[#FFFBF3] border border-[#E8DFCF] text-[#3E5368]">
                          {item.codeType} · Ch.{item.chapter}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#12263A] mt-0.5 line-clamp-2">
                        {item.description}
                      </p>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
