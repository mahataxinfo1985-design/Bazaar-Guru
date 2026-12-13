import React, { useState, useEffect, useRef } from 'react';
import { Search, CheckCircle2, AlertCircle, Loader2, ChevronDown } from 'lucide-react';
import {
  searchHsnViaBackend,
  searchSacViaBackend,
  validateHsnViaBackend,
  validateSacViaBackend,
  HsnSearchItem,
  HsnValidationResponse,
} from '../../services/hsn/hsnClientService';

interface HsnSelectorProps {
  value: string;
  onChange: (code: string, validation?: HsnValidationResponse) => void;
  codeType?: 'HSN' | 'SAC';
  asOfDate?: string;
  required?: boolean;
  compact?: boolean;
  placeholder?: string;
}

const PAGE_SIZE = 20;

export default function HsnSelector({
  value,
  onChange,
  codeType = 'HSN',
  asOfDate,
  required = true,
  compact = false,
  placeholder,
}: HsnSelectorProps) {
  const [query, setQuery] = useState(value || '');
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<HsnSearchItem[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [offset, setOffset] = useState(0);
  const [validation, setValidation] = useState<HsnValidationResponse | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const effectivePlaceholder =
    placeholder ||
    (codeType === 'SAC'
      ? 'Search SAC service code or description (e.g. 998313)...'
      : 'Search HSN goods code or description (e.g. 4016, 8471)...');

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

  // Debounced backend exact-match validation against authoritative table (hsn_master or sac_master)
  useEffect(() => {
    const clean = (value || '').trim();
    if (!clean) {
      setValidation(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res =
          codeType === 'SAC'
            ? await validateSacViaBackend(clean, asOfDate)
            : await validateHsnViaBackend(clean, asOfDate);
        setValidation(res);
      } catch {
        setValidation(null);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [value, codeType, asOfDate]);

  // Debounced paginated backend search when dropdown opens or query/type changes
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsLoading(true);
      setSearchError(null);
      try {
        const data =
          codeType === 'SAC'
            ? await searchSacViaBackend({ q: query, limit: PAGE_SIZE, offset: 0 })
            : await searchHsnViaBackend({ q: query, limit: PAGE_SIZE, offset: 0 });
        if (!cancelled) {
          setResults(data.results || []);
          setTotalMatches(data.total ?? data.results?.length ?? 0);
          setOffset(0);
        }
      } catch (err: any) {
        if (!cancelled) {
          setResults([]);
          setTotalMatches(0);
          setSearchError(err?.message || 'Failed to load master codes.');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, isOpen, codeType]);

  const handleLoadMore = async () => {
    const nextOffset = offset + PAGE_SIZE;
    setIsLoading(true);
    try {
      const data =
        codeType === 'SAC'
          ? await searchSacViaBackend({ q: query, limit: PAGE_SIZE, offset: nextOffset })
          : await searchHsnViaBackend({ q: query, limit: PAGE_SIZE, offset: nextOffset });
      setResults((prev) => [...prev, ...(data.results || [])]);
      setOffset(nextOffset);
      setTotalMatches(data.total ?? totalMatches);
    } catch {
      // keep existing results
    } finally {
      setIsLoading(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    setQuery(nextVal);
    setIsOpen(true);
    onChange(nextVal.trim());
  };

  const handleSelectItem = (item: HsnSearchItem) => {
    setQuery(item.code);
    setIsOpen(false);
    const val: HsnValidationResponse = {
      valid: item.isActive,
      code: item.code,
      codeType: item.codeType,
      classification: item.codeType === 'SAC' ? 'service' : 'goods',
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
          placeholder={effectivePlaceholder}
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
          onClick={() => setIsOpen((prev) => !prev)}
          className="absolute right-2 text-[#3E5368] hover:text-[#12263A] cursor-pointer"
          title={`Browse ${codeType} Master`}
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
                <strong>
                  {validation.codeType || codeType} {validation.code}
                </strong>
                {validation.description ? `: ${validation.description}` : ' (Verified in master; no dataset description)'}
              </span>
            </>
          ) : (
            <>
              <AlertCircle size={12} className="shrink-0 mt-0.5" />
              <span>
                {validation.error ||
                  `This ${codeType} code does not exist in the ${codeType} master.`}
              </span>
            </>
          )}
        </div>
      )}

      {/* Searchable Paginated Master Dropdown */}
      {isOpen && (
        <div className="absolute left-0 right-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-xl border border-[#E8DFCF] bg-white shadow-xl">
          <div className="sticky top-0 bg-[#FFFBF3] px-3 py-1.5 border-b border-[#E8DFCF] flex items-center justify-between text-[10px] font-semibold text-[#3E5368]">
            <span>{codeType === 'SAC' ? 'SAC Services Master' : 'HSN Goods Master'}</span>
            <span>
              {totalMatches > 0 ? `${results.length} of ${totalMatches}` : 'Exact code or description'}
            </span>
          </div>

          {searchError ? (
            <div className="p-3 text-center text-xs text-[#C23B3B]">{searchError}</div>
          ) : isLoading && results.length === 0 ? (
            <div className="p-3 text-center text-xs text-[#3E5368]">Searching {codeType} master...</div>
          ) : results.length === 0 ? (
            <div className="p-3 text-center text-xs text-[#3E5368]">
              No matching {codeType} code found in the authoritative {codeType} master.
            </div>
          ) : (
            <>
              <ul className="divide-y divide-[#E8DFCF]/60">
                {results.map((item) => (
                  <li key={`${item.codeType}-${item.code}`}>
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
                          {item.description || 'No description provided in master schedule'}
                        </p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              {results.length < totalMatches && (
                <div className="border-t border-[#E8DFCF] p-2 text-center bg-[#FFFBF3]">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={handleLoadMore}
                    className="text-[11px] font-semibold text-[#1F86CC] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {isLoading ? 'Loading...' : `Load more (${totalMatches - results.length} remaining)`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
