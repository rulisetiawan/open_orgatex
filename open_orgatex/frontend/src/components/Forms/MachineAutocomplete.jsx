import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Search, ChevronDown, X, Check } from 'lucide-react';

/**
 * Reusable searchable autocomplete combobox for selecting a dyeing machine.
 * Supports keyboard navigation (ArrowUp/ArrowDown/Enter/Escape), dark mode,
 * and optional "SEMUA" option for filter bars.
 */
export default function MachineAutocomplete({
  machines = [],
  value = '',
  onChange,
  placeholder = 'Ketik kode mesin, nama, jalur, atau IP...',
  allowAll = false,
  allLabel = 'SEMUA MESIN',
  size = 'md',
  className = '',
  disabled = false,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const containerRef = useRef(null);
  const inputRef = useRef(null);

  const selectedMachine = useMemo(() => {
    if (allowAll && (!value || value === 'SEMUA')) return null;
    return machines.find((m) => m.machine_no === value) || null;
  }, [machines, value, allowAll]);

  const formatDisplay = (m) => {
    if (!m) return allowAll ? allLabel : value || '';
    const ip = m.ip_address ? ` (${m.ip_address})` : '';
    return `${m.machine_no} - ${m.display_name || m.machine_no}${ip}`;
  };

  const filteredMachines = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...machines].sort((a, b) => {
      const aKey = a.machine_no === 'DA01' || a.machine_no === 'M_95';
      const bKey = b.machine_no === 'DA01' || b.machine_no === 'M_95';
      if (aKey && !bKey) return -1;
      if (!aKey && bKey) return 1;
      return (a.machine_no || '').localeCompare(b.machine_no || '', undefined, { numeric: true });
    });

    if (!q) return sorted;
    return sorted.filter((m) => {
      const hay = `${m.machine_no || ''} ${m.display_name || ''} ${m.group_name || ''} ${m.ip_address || ''} ${m.controller_type || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [machines, query]);

  const options = useMemo(() => {
    const list = [];
    if (allowAll) {
      const q = query.trim().toLowerCase();
      if (!q || allLabel.toLowerCase().includes(q) || 'semua'.includes(q)) {
        list.push({ isAll: true, machine_no: 'SEMUA', display_name: allLabel });
      }
    }
    return [...list, ...filteredMachines];
  }, [allowAll, allLabel, filteredMachines, query]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query, isOpen]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelect = (item) => {
    if (!item) return;
    onChange(item.machine_no);
    setIsOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((prev) => (options.length ? (prev + 1) % options.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((prev) => (options.length ? (prev - 1 + options.length) % options.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (options[highlightIdx]) {
        handleSelect(options[highlightIdx]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      setQuery('');
    }
  };

  const padCls = size === 'sm' ? 'py-1.5 pl-7 pr-12 text-[11px]' : 'py-2 pl-8 pr-14 text-xs';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="relative flex items-center">
        <Search className="h-3.5 w-3.5 absolute left-2.5 text-gray-400 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          disabled={disabled}
          value={isOpen ? query : formatDisplay(selectedMachine)}
          placeholder={isOpen ? placeholder : (allowAll ? allLabel : placeholder)}
          onFocus={() => {
            if (!disabled) {
              setIsOpen(true);
              setQuery('');
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className={`w-full bg-white dark:bg-slate-900 border ${
            isOpen ? 'border-primary ring-1 ring-primary/30' : 'border-stroke dark:border-gray-700'
          } text-black dark:text-white rounded font-mono font-semibold outline-none transition ${padCls}`}
        />
        <div className="absolute right-2 flex items-center gap-1">
          {((allowAll && value && value !== 'SEMUA') || (isOpen && query)) && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                if (isOpen && query) {
                  setQuery('');
                  inputRef.current?.focus();
                } else if (allowAll) {
                  onChange('SEMUA');
                  setQuery('');
                  setIsOpen(false);
                }
              }}
              className="text-gray-400 hover:text-gray-700 dark:hover:text-white p-0.5 rounded"
              title="Reset"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => {
              if (!disabled) {
                setIsOpen((o) => !o);
                if (!isOpen) {
                  setQuery('');
                  setTimeout(() => inputRef.current?.focus(), 0);
                }
              }
            }}
            className="text-gray-400 hover:text-gray-700 dark:hover:text-white p-0.5"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="absolute z-50 mt-1 w-full max-h-64 overflow-y-auto bg-white dark:bg-slate-900 border border-stroke dark:border-gray-700 rounded-md shadow-xl divide-y divide-gray-100 dark:divide-gray-800">
          {options.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11px] text-gray-500 dark:text-gray-400">
              Mesin tidak ditemukan untuk &quot;{query}&quot;
            </div>
          ) : (
            options.map((item, idx) => {
              const isSelected = item.machine_no === value;
              const isHighlighted = idx === highlightIdx;
              return (
                <button
                  key={item.machine_no}
                  type="button"
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(item);
                  }}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition ${
                    isHighlighted
                      ? 'bg-primary/10 dark:bg-primary/20 text-black dark:text-white'
                      : 'text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    {item.isAll ? (
                      <span className="font-bold font-mono text-primary">{item.display_name}</span>
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary font-mono font-bold text-[11px]">
                          {item.machine_no}
                        </span>
                        <span className="font-semibold truncate">{item.display_name || item.machine_no}</span>
                        {item.group_name && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-gray-400">
                            {item.group_name}
                          </span>
                        )}
                      </div>
                    )}
                    {!item.isAll && item.ip_address && (
                      <div className="text-[10px] font-mono text-gray-400 mt-0.5">
                        {item.ip_address}{item.controller_type ? ` • ${item.controller_type}` : ''}
                      </div>
                    )}
                  </div>
                  {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
