<?php
declare(strict_types=1);

/**
 * ==============================================================================
 * ILMUNA ECOSYSTEM WA BOT — DROP-IN PHP SDK CLIENT (SIAKAD · SSO · LEARN)
 * ==============================================================================
 * Salin atau `require_once` berkas ini dari Ilmuna SIAKAD, Margo One SSO, atau
 * Ilmuna Learn untuk mengirim notifikasi tombol interaktif WhatsApp (gaya PANDAWA)
 * secara aman lewat HMAC-SHA256 ke `https://wa.ilmuna.my.id/api/v1/notify.php`.
 * Kompatibel penuh PHP 7.4+ hingga PHP 8.3+.
 * ==============================================================================
 */

class IlmunaWaNotifyClient
{
    private string $notifyUrl;
    private string $publicKey;
    private string $hmacSecret;
    private int $timeoutSec;

    public function __construct(
        string $waBaseUrl = 'https://wa.ilmuna.my.id',
        string $publicKey = 'pk_wa_ilmuna_2026_bridge',
        string $hmacSecret = 'sk_wa_ilmuna_2026_hmac_shared_secret',
        int $timeoutSec = 8
    ) {
        $this->notifyUrl  = rtrim($waBaseUrl, '/') . '/api/v1/notify.php';
        $this->publicKey  = $publicKey;
        $this->hmacSecret = $hmacSecret;
        $this->timeoutSec = $timeoutSec;
    }

    /** SIAKAD: Pengingat Tagihan GSM Bulanan (H-3 / Jatuh Tempo / Tunggakan) */
    public function sendGsmReminder(array $recipients, string $studentName, string $kelas, string $bulanLabel, string $nominalFormatted, string $dueDate, string $checkoutUrl, string $vaNumber = ''): array
    {
        return $this->push('siakad_gsm_reminder', [
            'recipients'   => $recipients,
            'student_name' => $studentName,
            'kelas'        => $kelas,
            'bulan'        => $bulanLabel,
            'nominal'      => $nominalFormatted,
            'jatuh_tempo'  => $dueDate,
            'checkout_url' => $checkoutUrl,
            'va_number'    => $vaNumber,
        ]);
    }

    /** SIAKAD: Bukti Pembayaran GSM Lunas & Mutasi Kas (Cash / Payment Gateway) */
    public function sendGsmPaid(array $recipients, string $studentName, string $kelas, string $bulanLabel, string $nominalFormatted, string $mutasiCode, string $method, string $receiptUrl): array
    {
        return $this->push('siakad_gsm_paid', [
            'recipients'   => $recipients,
            'student_name' => $studentName,
            'kelas'        => $kelas,
            'bulan'        => $bulanLabel,
            'nominal'      => $nominalFormatted,
            'kode_mutasi'  => $mutasiCode,
            'metode'       => $method,
            'receipt_url'  => $receiptUrl,
        ]);
    }

    /** SIAKAD: Notifikasi Absensi Harian Gerbang (Kiosk QR / RFID / ACR122U) */
    public function sendDailyAttendance(array $recipients, string $studentName, string $kelas, string $mode, string $status, string $jam, int $lateMinutes = 0): array
    {
        return $this->push('siakad_daily_attendance', [
            'recipients'   => $recipients,
            'student_name' => $studentName,
            'kelas'        => $kelas,
            'mode'         => $mode,   // 'check_in' | 'check_out'
            'status'       => $status, // 'Tepat Waktu' | 'Terlambat' | 'Pulang'
            'jam'          => $jam,
            'late_minutes' => $lateMinutes,
        ]);
    }

    /** SIAKAD: Notifikasi E-Rapor Semester Terbit */
    public function sendEraporPublished(array $recipients, string $studentName, string $kelas, string $semesterLabel, string $eraporUrl): array
    {
        return $this->push('siakad_erapor_published', [
            'recipients'   => $recipients,
            'student_name' => $studentName,
            'kelas'        => $kelas,
            'semester'     => $semesterLabel,
            'erapor_url'   => $eraporUrl,
        ]);
    }

    /** MARGO ONE SSO: Kirim Kode OTP dengan Tombol Salin 1-Klik (`cta_copy`) */
    public function sendSsoOtp(string $phone, string $otpCode, string $userName = 'Pengguna', int $validMinutes = 5, string $purpose = 'Verifikasi Login Margo One SSO'): array
    {
        return $this->push('sso_otp_code', [
            'recipients'    => [$phone],
            'otp_code'      => $otpCode,
            'user_name'     => $userName,
            'valid_minutes' => $validMinutes,
            'purpose'       => $purpose,
        ]);
    }

    /** MARGO ONE SSO: Peringatan Login / Sesi Baru */
    public function sendSsoLoginAlert(string $phone, string $userName, string $appName, string $ipAddress, string $deviceInfo, string $manageUrl = 'https://margo-one.ilmuna.my.id/profile'): array
    {
        return $this->push('sso_login_alert', [
            'recipients'  => [$phone],
            'user_name'   => $userName,
            'app_name'    => $appName,
            'ip_address'  => $ipAddress,
            'device_info' => $deviceInfo,
            'manage_url'  => $manageUrl,
        ]);
    }

    /** MARGO ONE SSO: Notifikasi Agenda & Kaldik Terpadu */
    public function sendSsoAgenda(array $recipients, string $title, string $dateLabel, string $description = '', string $agendaUrl = 'https://margo-one.ilmuna.my.id/agenda'): array
    {
        return $this->push('sso_agenda_notif', [
            'recipients'  => $recipients,
            'title'       => $title,
            'date_label'  => $dateLabel,
            'description' => $description,
            'agenda_url'  => $agendaUrl,
        ]);
    }

    /** Kirim payload bertanda tangan HMAC-SHA256 ke WA Bot */
    public function push(string $event, array $payload): array
    {
        if (!function_exists('curl_init')) {
            return ['success' => false, 'http_status' => 0, 'message' => 'Ekstensi PHP cURL tidak aktif.'];
        }

        $body = (string)json_encode(array_merge(['event' => $event], $payload), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $ts   = (string)time();
        $sig  = hash_hmac('sha256', $ts . '.' . $body, $this->hmacSecret);

        $ch = curl_init($this->notifyUrl);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json; charset=utf-8',
                'Accept: application/json',
                'X-Ilmuna-Key: ' . $this->publicKey,
                'X-Ilmuna-Timestamp: ' . $ts,
                'X-Ilmuna-Signature: ' . $sig,
            ],
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT        => $this->timeoutSec,
        ]);

        $raw  = curl_exec($ch);
        $err  = curl_error($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($raw === false) {
            return ['success' => false, 'http_status' => 0, 'message' => 'cURL error: ' . $err];
        }

        $decoded = json_decode((string)$raw, true);
        return [
            'success'     => $code >= 200 && $code < 300 && !empty($decoded['success']),
            'http_status' => $code,
            'message'     => (string)($decoded['message'] ?? "HTTP {$code}"),
            'data'        => is_array($decoded['data'] ?? null) ? $decoded['data'] : [],
        ];
    }
}
