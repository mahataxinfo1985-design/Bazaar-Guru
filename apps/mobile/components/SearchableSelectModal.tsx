import React, { useMemo, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Check, ChevronDown, Search } from 'lucide-react-native';
import { BG_COLORS, BG_RADIUS } from '../theme/tokens';
import { ModalSheet } from './ModalSheet';
import { Badge, BgInput } from './ui';

export interface SearchableSelectOption {
  id: string;
  label: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: 'blue' | 'orange' | 'green' | 'red' | 'neutral';
  keywords?: string;
}

export function SearchableSelectField({
  label,
  valueId,
  options,
  placeholder = 'Tap to search & select...',
  modalTitle = 'Select Option',
  searchPlaceholder = 'Search by name, code, GSTIN, phone...',
  emptyText = 'No matching records found.',
  allowClear = false,
  clearLabel = 'Clear selection',
  onSelect,
}: {
  label?: string;
  valueId?: string | null;
  options: SearchableSelectOption[];
  placeholder?: string;
  modalTitle?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  clearLabel?: string;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => options.find((o) => o.id === valueId) || null,
    [options, valueId]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => {
      return (
        o.label.toLowerCase().includes(q) ||
        (o.subtitle && o.subtitle.toLowerCase().includes(q)) ||
        (o.badge && o.badge.toLowerCase().includes(q)) ||
        (o.keywords && o.keywords.toLowerCase().includes(q))
      );
    });
  }, [options, query]);

  return (
    <View style={{ gap: 4 }}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <TouchableOpacity
        onPress={() => {
          setQuery('');
          setOpen(true);
        }}
        style={styles.trigger}
        accessibilityRole="button"
        accessibilityLabel={
          label
            ? `${label}: ${selected ? selected.label : placeholder}`
            : selected
              ? selected.label
              : placeholder
        }
      >
        <View style={{ flex: 1 }}>
          <Text
            style={[styles.triggerText, !selected && { color: '#7C8EA1', fontWeight: '500' }]}
            numberOfLines={1}
          >
            {selected ? selected.label : placeholder}
          </Text>
          {selected?.subtitle ? (
            <Text style={styles.triggerSub} numberOfLines={1}>
              {selected.subtitle}
            </Text>
          ) : null}
        </View>
        <ChevronDown size={18} color={BG_COLORS.muted} />
      </TouchableOpacity>

      <ModalSheet
        visible={open}
        title={modalTitle}
        subtitle={`${options.length} available record${options.length === 1 ? '' : 's'}`}
        onClose={() => setOpen(false)}
        scrollable={false}
        maxHeight="85%"
      >
        <BgInput
          value={query}
          onChangeText={setQuery}
          placeholder={searchPlaceholder}
          autoCapitalize="none"
          accessibilityLabel={searchPlaceholder}
        />

        {allowClear && valueId ? (
          <TouchableOpacity
            onPress={() => {
              onSelect('');
              setOpen(false);
            }}
            style={styles.clearBtn}
            accessibilityRole="button"
            accessibilityLabel={clearLabel}
          >
            <Text style={styles.clearText}>{clearLabel}</Text>
          </TouchableOpacity>
        ) : null}

        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          style={styles.list}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Search size={20} color={BG_COLORS.muted} />
              <Text style={styles.emptyText}>{emptyText}</Text>
            </View>
          }
          renderItem={({ item }) => {
            const isSel = item.id === valueId;
            return (
              <TouchableOpacity
                onPress={() => {
                  onSelect(item.id);
                  setOpen(false);
                }}
                style={[styles.row, isSel && styles.rowSelected]}
                accessibilityRole="button"
                accessibilityState={{ selected: isSel }}
                accessibilityLabel={`${item.label}${item.subtitle ? `, ${item.subtitle}` : ''}`}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={styles.rowLabel} numberOfLines={1}>
                      {item.label}
                    </Text>
                    {item.badge ? (
                      <Badge label={item.badge} tone={item.badgeTone || 'neutral'} />
                    ) : null}
                  </View>
                  {item.subtitle ? (
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {item.subtitle}
                    </Text>
                  ) : null}
                </View>
                {isSel ? <Check size={18} color={BG_COLORS.blue} /> : null}
              </TouchableOpacity>
            );
          }}
        />
      </ModalSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: BG_COLORS.muted,
  },
  trigger: {
    minHeight: 46,
    borderRadius: BG_RADIUS.sm,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  triggerText: {
    fontSize: 14,
    fontWeight: '700',
    color: BG_COLORS.navy,
  },
  triggerSub: {
    fontSize: 11,
    color: BG_COLORS.muted,
    marginTop: 1,
  },
  clearBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#F4C7C7',
    backgroundColor: BG_COLORS.redSoft,
    justifyContent: 'center',
    alignItems: 'center',
  },
  clearText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: BG_COLORS.red,
  },
  list: {
    maxHeight: 360,
  },
  emptyBox: {
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: {
    fontSize: 12.5,
    color: BG_COLORS.muted,
    textAlign: 'center',
  },
  row: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  rowSelected: {
    borderColor: BG_COLORS.blue,
    backgroundColor: BG_COLORS.blueSoft,
  },
  rowLabel: {
    fontSize: 13.5,
    fontWeight: '700',
    color: BG_COLORS.navy,
    flexShrink: 1,
  },
  rowSub: {
    fontSize: 11.5,
    color: BG_COLORS.muted,
  },
});
