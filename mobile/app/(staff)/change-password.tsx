import React, { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '@/components/ui';
import { useChangePassword } from '@/modules/auth/auth.queries';
import { ApiError } from '@/lib/api';
import { S, shadow } from '@/theme/staff';
import { PrimaryButton } from '@/modules/staff/StaffUI';

// Logged-in staff change their password here (current + new), unlike the logged-out
// "Forgot password" flow which resets it by email code. See Profile · Change password.
export default function ChangePasswordScreen() {
  const router = useRouter();
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checks = useMemo(
    () => ({
      length: next.length >= 8,
      match: next.length > 0 && next === repeat,
    }),
    [next, repeat],
  );
  const canSubmit = current.length > 0 && checks.length && checks.match && !change.isPending;

  async function submit() {
    if (!canSubmit) return;
    setError(null);
    try {
      await change.mutateAsync({ currentPassword: current, newPassword: next });
      router.back();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change your password. Try again.');
    }
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <SafeAreaView style={styles.header} edges={['top']}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()} activeOpacity={0.8}>
          <Icon name="chevronLeft" size={20} color={S.ink} strokeWidth={2.2} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Change password</Text>
      </SafeAreaView>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={[styles.card, shadow]}>
          <Field
            label="Current password"
            value={current}
            onChangeText={setCurrent}
            show={showCurrent}
            onToggleShow={() => setShowCurrent((v) => !v)}
            autoComplete="current-password"
          />
          <Field
            label="New password"
            value={next}
            onChangeText={setNext}
            show={showNext}
            onToggleShow={() => setShowNext((v) => !v)}
            autoComplete="new-password"
            placeholder="At least 8 characters"
          />
          <Field
            label="Repeat new password"
            value={repeat}
            onChangeText={setRepeat}
            show={showNext}
            autoComplete="new-password"
          />

          <View style={styles.checklist}>
            <CheckItem ok={checks.length} text="At least 8 characters" />
            <CheckItem ok={checks.match} text="Both passwords match" />
          </View>
        </View>

        {error && <Text style={styles.errorText}>{error}</Text>}

        <PrimaryButton title="Save new password" disabled={!canSubmit} loading={change.isPending} onPress={submit} style={{ marginTop: 16 }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field({
  label,
  value,
  onChangeText,
  show,
  onToggleShow,
  autoComplete,
  placeholder,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  show: boolean;
  onToggleShow?: () => void;
  autoComplete?: 'current-password' | 'new-password';
  placeholder?: string;
}) {
  return (
    <View style={styles.fieldGroup}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={!show}
          autoComplete={autoComplete}
          placeholder={placeholder ?? '••••••••••••'}
          placeholderTextColor={S.ink3}
        />
        {onToggleShow && (
          <TouchableOpacity onPress={onToggleShow} style={styles.eyeBtn}>
            <Icon name={show ? 'eyeOff' : 'eye'} size={20} color={S.ink3} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

function CheckItem({ ok, text }: { ok: boolean; text: string }) {
  return (
    <View style={styles.checkItem}>
      <View style={[styles.checkDot, ok && styles.checkDotOk]}>{ok && <Icon name="check" size={11} color={S.onBlue} />}</View>
      <Text style={[styles.checkText, ok && { color: S.ink }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: S.bg },

  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 },
  backBtn: { width: 40, height: 40, borderRadius: 13, backgroundColor: S.card, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 20, fontWeight: '800', color: S.ink },

  body: { padding: 16, paddingBottom: 40 },
  card: { backgroundColor: S.card, borderRadius: 18, padding: 16, gap: 4 },

  fieldGroup: { marginBottom: 14 },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: S.ink2, marginBottom: 6 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: S.border,
    borderRadius: 12,
    backgroundColor: S.card,
    height: 50,
    paddingHorizontal: 14,
  },
  input: { flex: 1, fontSize: 15, color: S.ink },
  eyeBtn: { padding: 6, marginLeft: 6 },

  checklist: { marginTop: 8, gap: 8 },
  checkItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkDot: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: S.border, alignItems: 'center', justifyContent: 'center' },
  checkDotOk: { backgroundColor: S.green, borderColor: S.green },
  checkText: { fontSize: 13, color: S.ink2 },

  errorText: { fontSize: 13, color: S.red, textAlign: 'center', marginTop: 12 },
});
