import React from 'react';
import {
  DimensionValue,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { BG_COLORS } from '../theme/tokens';

export interface ModalSheetProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  headerIcon?: React.ReactNode;
  headerColor?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  scrollable?: boolean;
  maxHeight?: DimensionValue;
}

/**
 * Shared accessible bottom-sheet modal with:
 * - Android hardware Back (`onRequestClose`)
 * - Platform-appropriate `KeyboardAvoidingView`
 * - Safe-area bottom padding for gesture / 3-button navbars
 * - Minimum 44x44 accessible close button
 */
export function ModalSheet({
  visible,
  title,
  subtitle,
  headerIcon,
  headerColor = BG_COLORS.navy,
  onClose,
  children,
  footer,
  scrollable = true,
  maxHeight = '90%',
}: ModalSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.keyboardRoot}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityLabel="Close dialog backdrop"
        >
          <Pressable
            style={[
              styles.sheet,
              { maxHeight, paddingBottom: Math.max(insets.bottom, 16) },
            ]}
            onPress={() => {}}
            accessibilityViewIsModal
          >
            <View style={styles.header}>
              <View style={styles.titleRow}>
                {headerIcon}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.title, { color: headerColor }]} numberOfLines={2}>
                    {title}
                  </Text>
                  {subtitle ? (
                    <Text style={styles.subtitle} numberOfLines={2}>
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
              </View>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel={`Close ${title}`}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              >
                <X size={20} color={BG_COLORS.navy} />
              </TouchableOpacity>
            </View>

            {scrollable ? (
              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {children}
              </ScrollView>
            ) : (
              <View style={styles.nonScrollBody}>{children}</View>
            )}

            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboardRoot: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(18, 38, 58, 0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: BG_COLORS.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 18,
    paddingTop: 16,
    borderTopWidth: 1,
    borderColor: BG_COLORS.border,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 11.5,
    color: BG_COLORS.muted,
    marginTop: 2,
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BG_COLORS.surfaceSoft,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    gap: 10,
    paddingBottom: 8,
  },
  nonScrollBody: {
    gap: 10,
  },
  footer: {
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
  },
});
