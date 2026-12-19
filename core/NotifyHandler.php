<?php
declare(strict_types=1);

/**
 * ==============================================================================
 * ILMUNA WA BOT — PUSH NOTIFICATION HANDLER (LEARN -> WA BOT)
 * ==============================================================================
 * Memproses payload event real-time dari Ekosistem Ilmuna (`POST /api/v1/notify.php`)
 * sesuai kontrak API_INTEGRATION.md (100% Native Buttons / CTA URL / CTA Copy):
 * - Ilmuna Learn   : absensi_alert, pelanggaran_bk, perizinan_baru, perizinan_status, academic_broadcast
 * - Ilmuna SIAKAD  : siakad_gsm_reminder, siakad_gsm_paid, siakad_daily_attendance, siakad_erapor_published
 * - Margo One SSO  : sso_otp_code (CTA Copy 1-klik!), sso_login_alert, sso_agenda_notif
 * ==============================================================================
 */

class NotifyHandler
{
    private PDO $pdo;
    private BroadcastEngine $broadcastEngine;

    public function __construct(PDO $pdo, BroadcastEngine $broadcastEngine)
    {
        $this->pdo             = $pdo;
        $this->broadcastEngine = $broadcastEngine;
    }

    /**
     * Proses payload event push dari Ilmuna Learn
     */
    public function handleEvent(array $data, bool $sendImmediately = true): array
    {
        $event = strtolower(trim((string)($data['event'] ?? '')));
        if ($event === '') {
            return ['success' => false, 'http_status' => 400, 'message' => 'Field "event" wajib diisi.', 'data' => []];
        }

        switch ($event) {
            case 'absensi_alert':
                $result = $this->handleAbsensiAlert($data, $sendImmediately);
                break;
            case 'pelanggaran_bk':
                $result = $this->handlePelanggaranBk($data, $sendImmediately);
                break;
            case 'perizinan_baru':
                $result = $this->handlePerizinanBaru($data, $sendImmediately);
                break;
            case 'perizinan_status':
                $result = $this->handlePerizinanStatus($data, $sendImmediately);
                break;
            case 'academic_broadcast':
                $result = $this->handleAcademicBroadcast($data);
                break;
            case 'siakad_gsm_reminder':
                $result = $this->handleSiakadGsmReminder($data, $sendImmediately);
                break;
            case 'siakad_gsm_paid':
                $result = $this->handleSiakadGsmPaid($data, $sendImmediately);
                break;
            case 'siakad_daily_attendance':
                $result = $this->handleSiakadDailyAttendance($data, $sendImmediately);
                break;
            case 'siakad_erapor_published':
                $result = $this->handleSiakadEraporPublished($data, $sendImmediately);
                break;
            case 'sso_otp_code':
                $result = $this->handleSsoOtpCode($data, $sendImmediately);
                break;
            case 'sso_login_alert':
                $result = $this->handleSsoLoginAlert($data, $sendImmediately);
                break;
            case 'sso_agenda_notif':
                $result = $this->handleSsoAgendaNotif($data, $sendImmediately);
                break;
            default:
                $result = [
                    'success'     => false,
                    'http_status' => 400,
                    'message'     => "Event '{$event}' tidak dikenali.",
                    'data'        => [],
                ];
                break;
        }

        wa_log_sync(
            $this->pdo,
            'learn_to_wa',
            $event,
            (int)($result['http_status'] ?? 200),
            mb_substr((string)json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 500, 'UTF-8'),
            mb_substr((string)($result['message'] ?? 'OK'), 0, 500, 'UTF-8')
        );

        return $result;
    }

    private function handleAbsensiAlert(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $status      = trim((string)($data['status'] ?? 'Alpa'));
        $tanggal     = trim((string)($data['tanggal'] ?? date('Y-m-d')));
        $portalUrl   = trim((string)($data['portal_url'] ?? (LEARN_PUBLIC_URL . '/dashboard/orang-tua')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "Assalamu'alaikum Bapak/Ibu Wali Murid.\n\n"
            . "Menginformasikan status kehadiran ananda hari ini:\n"
            . "• Nama Siswa : *{$studentName}*\n"
            . "• Kelas      : *{$kelas}*\n"
            . "• Tanggal    : *{$tanggal}*\n"
            . "• Status     : *⚠️ {$status}*\n\n"
            . "🌐 Portal Ortu: {$portalUrl}\n"
            . 'Silakan konfirmasi alasan melalui tombol di bawah ini.';

        $buttons = [
            ['id' => 'ORTU_CONFIRM_ABSEN_' . preg_replace('/\D+/', '', $tanggal), 'title' => '📩 Konfirmasi Alasan'],
            ['id' => 'MENU_ORTU_PORTAL', 'title' => '🌐 Buka Portal Ortu'],
        ];

        $this->primeRecipientsButtonMap($recipients, $buttons, 'NOTIF_ABSENSI');

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'buttons',
            [
                'header'  => '📅 Notifikasi Kehadiran Siswa',
                'body'    => $body,
                'footer'  => 'Ilmuna Learn · Presensi Real-Time',
                'buttons' => $buttons,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi absensi ({$status}) diproses untuk {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handlePelanggaranBk(array $data, bool $sendNow): array
    {
        $recipients   = (array)($data['recipients'] ?? []);
        $studentName  = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas        = trim((string)($data['kelas'] ?? '-'));
        $jenis        = trim((string)($data['jenis_pelanggaran'] ?? 'Pelanggaran Tata Tertib'));
        $poin         = (int)($data['poin'] ?? 0);
        $indeksSisa   = (int)($data['indeks_disiplin_sisa'] ?? max(0, 100 - $poin));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "Assalamu'alaikum Bapak/Ibu Wali Murid.\n\n"
            . "Berikut pemberitahuan *Catatan Bimbingan Konseling (BK)* ananda:\n"
            . "• Nama Siswa        : *{$studentName}* ({$kelas})\n"
            . "• Catatan           : *{$jenis}*\n"
            . "• Poin Pelanggaran  : *-{$poin} poin*\n"
            . "• Sisa Indeks BK    : *{$indeksSisa}/100*\n\n"
            . 'Mohon sinergi pembinaan karakter bersama di rumah.';

        $buttons = [
            ['id' => 'MENU_ORTU_BK',     'title' => '⚠️ Detail Catatan BK'],
            ['id' => 'MENU_ORTU_PORTAL', 'title' => '🌐 Buka Portal Ortu'],
        ];

        $this->primeRecipientsButtonMap($recipients, $buttons, 'NOTIF_BK');

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'buttons',
            [
                'header'  => '⚠️ Pemberitahuan Catatan BK',
                'body'    => $body,
                'footer'  => 'Ilmuna Learn · Bimbingan Konseling',
                'buttons' => $buttons,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi pelanggaran BK diproses untuk {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handlePerizinanBaru(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $izinId      = (int)($data['izin_id'] ?? 0);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $jenisIzin   = trim((string)($data['jenis_izin'] ?? 'Izin'));
        $alasan      = trim((string)($data['alasan'] ?? '-'));
        $gpsLink     = trim((string)($data['gps_link'] ?? ''));
        $buktiUrl    = trim((string)($data['bukti_url'] ?? ''));

        if ($recipients === [] || $izinId <= 0) {
            return ['success' => false, 'http_status' => 422, 'message' => 'izin_id atau recipients tidak valid.', 'data' => []];
        }

        $body = "*📩 PENGAJUAN PERIZINAN SISWA (#{$izinId})*\n\n"
            . "• Siswa  : *{$studentName}* ({$kelas})\n"
            . "• Jenis  : *{$jenisIzin}*\n"
            . "• Alasan : {$alasan}\n"
            . ($gpsLink !== '' ? "• Lokasi : {$gpsLink}\n" : '')
            . "\nSilakan setujui atau tolak langsung melalui tombol di bawah ini:";

        $buttons = [
            ['id' => 'GURU_APPROVE_IZIN_' . $izinId, 'title' => '✅ Setujui Izin'],
            ['id' => 'GURU_REJECT_IZIN_' . $izinId,  'title' => '❌ Tolak Izin'],
        ];

        $this->primeRecipientsButtonMap($recipients, $buttons, 'GURU_IZIN_NOTIF');

        $payloadType = $buktiUrl !== '' ? 'media' : 'buttons';
        $payload = $buktiUrl !== ''
            ? [
                'media_type'   => 'image',
                'media_url'    => $buktiUrl,
                'caption'      => $body,
                'buttons_body' => "Aksi cepat untuk pengajuan izin *{$studentName}* (#{$izinId}):",
                'buttons'      => $buttons,
                'header'       => 'Approval Perizinan Siswa',
                'footer'       => 'Ilmuna Learn · Approval 1-Klik',
            ]
            : [
                'header'  => 'Approval Perizinan Siswa',
                'body'    => $body,
                'footer'  => 'Ilmuna Learn · Approval 1-Klik',
                'buttons' => $buttons,
            ];

        $res = $this->broadcastEngine->enqueuePriorityNotification($recipients, $payloadType, $payload, $sendNow);

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi pengajuan izin #{$izinId} diproses untuk {$res['queued']} guru.",
            'data'        => $res,
        ];
    }

    private function handlePerizinanStatus(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $status      = trim((string)($data['status'] ?? 'Disetujui'));
        $guruName    = trim((string)($data['guru_name'] ?? 'Guru / Wali Kelas'));
        $tanggal     = trim((string)($data['tanggal'] ?? date('Y-m-d')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $icon = stripos($status, 'setuju') !== false ? '✅' : '❌';
        $body = "*{$icon} PEMBARUAN STATUS PERIZINAN*\n\n"
            . "Pengajuan izin ananda *{$studentName}* tanggal *{$tanggal}* telah *{$status}* oleh *{$guruName}*.";

        $buttons = [['id' => 'MENU_MAIN', 'title' => '📋 Buka Menu Utama']];
        $this->primeRecipientsButtonMap($recipients, $buttons, 'NOTIF_IZIN_STATUS');

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'buttons',
            ['header' => 'Status Perizinan', 'body' => $body, 'buttons' => $buttons],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Konfirmasi status izin ({$status}) dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleAcademicBroadcast(array $data): array
    {
        $res = $this->broadcastEngine->createAcademicBroadcast($data);
        return [
            'success'     => (bool)($res['success'] ?? false),
            'http_status' => !empty($res['success']) ? 200 : 422,
            'message'     => !empty($res['duplicate_skipped'])
                ? 'Auto-broadcast akademik sudah terjadwal sebelumnya (idempotent skip).'
                : ('Auto-broadcast akademik dijadwalkan untuk ' . (int)($res['total_targets'] ?? 0) . ' penerima.'),
            'data'        => $res,
        ];
    }

    // ==========================================================================
    // EKOSISTEM ILMUNA SIAKAD (GSM · ABSENSI GERBANG RFID/QR · E-RAPOR)
    // ==========================================================================

    private function handleSiakadGsmReminder(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $bulan       = trim((string)($data['bulan'] ?? date('F Y')));
        $nominal     = trim((string)($data['nominal'] ?? '-'));
        $dueDate     = trim((string)($data['jatuh_tempo'] ?? '-'));
        $vaNumber    = trim((string)($data['va_number'] ?? ''));
        $siakadPub   = rtrim((string)wa_get_setting('siakad_public_url', SIAKAD_PUBLIC_URL, $this->pdo), '/');
        $checkoutUrl = trim((string)($data['checkout_url'] ?? ($siakadPub . '/dashboard/orang-tua')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "Assalamu'alaikum Bapak/Ibu Wali Murid.\n\n"
            . "Pengingat *Pembayaran GSM (Gerakan Sekolah Mengaji)* ananda:\n"
            . "• Nama Siswa  : *{$studentName}* ({$kelas})\n"
            . "• Bulan       : *{$bulan}*\n"
            . "• Nominal     : *{$nominal}*\n"
            . "• Jatuh Tempo : *{$dueDate}*\n"
            . ($vaNumber !== '' ? "• Virtual Acc : `{$vaNumber}`\n" : '')
            . "\nPembayaran dapat dilakukan secara online (QRIS / Virtual Account / E-Wallet Auto-Lunas) atau tunai di sekolah.";

        if ($vaNumber !== '' && empty($data['prefer_url'])) {
            $res = $this->broadcastEngine->enqueuePriorityNotification(
                $recipients,
                'cta_copy',
                [
                    'header'      => '💰 Pengingat Tagihan GSM',
                    'body'        => $body . "\n\n🌐 Bayar online: {$checkoutUrl}",
                    'footer'      => 'Ilmuna SIAKAD · Pembayaran GSM',
                    'button_text' => '📋 Salin Nomor VA',
                    'code'        => $vaNumber,
                ],
                $sendNow
            );
        } else {
            $res = $this->broadcastEngine->enqueuePriorityNotification(
                $recipients,
                'cta_url',
                [
                    'header'      => '💰 Pengingat Tagihan GSM',
                    'body'        => $body,
                    'footer'      => 'Ilmuna SIAKAD · Pembayaran GSM',
                    'button_text' => '💳 Bayar GSM Online',
                    'url'         => $checkoutUrl,
                ],
                $sendNow
            );
        }

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Pengingat GSM ({$bulan}) diproses untuk {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleSiakadGsmPaid(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $bulan       = trim((string)($data['bulan'] ?? date('F Y')));
        $nominal     = trim((string)($data['nominal'] ?? '-'));
        $mutasiCode  = trim((string)($data['kode_mutasi'] ?? ('GSM-' . date('Ym') . '-0001')));
        $metode      = trim((string)($data['metode'] ?? 'Payment Gateway'));
        $siakadPub   = rtrim((string)wa_get_setting('siakad_public_url', SIAKAD_PUBLIC_URL, $this->pdo), '/');
        $receiptUrl  = trim((string)($data['receipt_url'] ?? ($siakadPub . '/dashboard/orang-tua')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "Alhamdulillah, pembayaran *GSM (Gerakan Sekolah Mengaji)* ananda telah *LUNAS & TERVERIFIKASI* ✅\n\n"
            . "• No. Mutasi : *{$mutasiCode}*\n"
            . "• Nama Siswa : *{$studentName}* ({$kelas})\n"
            . "• Bulan GSM  : *{$bulan}*\n"
            . "• Nominal    : *{$nominal}*\n"
            . "• Metode     : *{$metode}*\n\n"
            . 'Tekan tombol di bawah ini untuk mengunduh Kuitansi PDF Resmi ber-QR verifikasi.';

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'cta_url',
            [
                'header'      => '✅ Pembayaran GSM Lunas',
                'body'        => $body,
                'footer'      => 'Ilmuna SIAKAD · Buku Mutasi Kas GSM',
                'button_text' => '🧾 Unduh Kuitansi PDF',
                'url'         => $receiptUrl,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Bukti lunas GSM ({$mutasiCode}) dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleSiakadDailyAttendance(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $mode        = strtolower(trim((string)($data['mode'] ?? 'check_in')));
        $status      = trim((string)($data['status'] ?? ($mode === 'check_out' ? 'Pulang' : 'Tepat Waktu')));
        $jam         = trim((string)($data['jam'] ?? date('H:i')));
        $lateMins    = (int)($data['late_minutes'] ?? 0);

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $isLate = $lateMins > 0 || stripos($status, 'lambat') !== false;
        $label  = $mode === 'check_out' ? 'Check-Out (Pulang Sekolah)' : 'Check-In (Masuk Gerbang)';
        $badge  = $isLate ? "⚠️ Terlambat ({$lateMins} menit)" : "✅ {$status}";

        $body = "Assalamu'alaikum Bapak/Ibu Wali Murid.\n\n"
            . "Notifikasi *Presensi Harian Gerbang (Kiosk RFID/QR)* ananda:\n"
            . "• Nama Siswa : *{$studentName}* ({$kelas})\n"
            . "• Jenis      : *{$label}*\n"
            . "• Waktu Scan : *{$jam} WIB*\n"
            . "• Status     : *{$badge}*";

        $buttons = [
            ['id' => 'MENU_SIAKAD_ABSENSI_HARIAN', 'title' => '🏫 Rekap Absensi'],
            ['id' => 'MENU_SIAKAD_GSM',            'title' => '💰 Cek Tagihan GSM'],
            ['id' => 'MENU_ECOSYSTEM_DRAWER',      'title' => '🗂️ Semua Layanan'],
        ];
        $this->primeRecipientsButtonMap($recipients, $buttons, 'SIAKAD_ATTENDANCE_NOTIF');

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'buttons',
            [
                'header'  => '🏫 Presensi Gerbang Sekolah',
                'body'    => $body,
                'footer'  => 'Ilmuna SIAKAD · Kiosk Presensi Real-Time',
                'buttons' => $buttons,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi presensi gerbang ({$label}) dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleSiakadEraporPublished(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $studentName = trim((string)($data['student_name'] ?? 'Siswa'));
        $kelas       = trim((string)($data['kelas'] ?? '-'));
        $semester    = trim((string)($data['semester'] ?? 'Semester Berjalan'));
        $siakadPub   = rtrim((string)wa_get_setting('siakad_public_url', SIAKAD_PUBLIC_URL, $this->pdo), '/');
        $eraporUrl   = trim((string)($data['erapor_url'] ?? ($siakadPub . '/dashboard/orang-tua')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "Assalamu'alaikum Bapak/Ibu Wali Murid.\n\n"
            . "*E-Rapor Resmi Ilmuna SIAKAD* untuk ananda *{$studentName}* ({$kelas}) — *{$semester}* telah diterbitkan.\n\n"
            . 'Tekan tombol di bawah ini untuk melihat nilai, absensi harian, catatan wali kelas, dan mencetak E-Rapor PDF.';

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'cta_url',
            [
                'header'      => '🎓 E-Rapor Semester Terbit',
                'body'        => $body,
                'footer'      => 'Ilmuna SIAKAD · Akademik & E-Rapor',
                'button_text' => '🎓 Buka E-Rapor SIAKAD',
                'url'         => $eraporUrl,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi E-Rapor ({$semester}) dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    // ==========================================================================
    // EKOSISTEM MARGO ONE SSO (OTP CTA_COPY · LOGIN ALERT · AGENDA TERPADU)
    // ==========================================================================

    private function handleSsoOtpCode(array $data, bool $sendNow): array
    {
        $recipients = (array)($data['recipients'] ?? []);
        $otpCode    = trim((string)($data['otp_code'] ?? $data['code'] ?? ''));
        $userName   = trim((string)($data['user_name'] ?? 'Pengguna'));
        $validMins  = max(1, (int)($data['valid_minutes'] ?? 5));
        $purpose    = trim((string)($data['purpose'] ?? 'Verifikasi Keamanan Margo One SSO'));

        if ($recipients === [] || $otpCode === '') {
            return ['success' => false, 'http_status' => 422, 'message' => 'otp_code atau recipients kosong.', 'data' => []];
        }

        $body = "Halo *{$userName}*,\n\n"
            . "Berikut kode verifikasi *{$purpose}* Anda:\n"
            . "🔐 Kode OTP: *{$otpCode}*\n\n"
            . "Berlaku *{$validMins} menit*. Demi keamanan Guardian Dome & Margo One SSO, *jangan berikan kode ini kepada siapa pun*.";

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'cta_copy',
            [
                'header'      => '🔐 Kode Verifikasi Margo One SSO',
                'body'        => $body,
                'footer'      => 'Margo One SSO · Zero-Trust Security',
                'button_text' => '📋 Salin Kode OTP',
                'code'        => $otpCode,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Kode OTP Margo One SSO dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleSsoLoginAlert(array $data, bool $sendNow): array
    {
        $recipients = (array)($data['recipients'] ?? []);
        $userName   = trim((string)($data['user_name'] ?? 'Pengguna'));
        $appName    = trim((string)($data['app_name'] ?? 'Ekosistem Ilmuna'));
        $ip         = trim((string)($data['ip_address'] ?? '-'));
        $device     = trim((string)($data['device_info'] ?? 'Perangkat Browser'));
        $ssoPub     = rtrim((string)wa_get_setting('sso_public_url', SSO_PUBLIC_URL, $this->pdo), '/');
        $manageUrl  = trim((string)($data['manage_url'] ?? ($ssoPub . '/profile')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "🔔 *Aktivitas Login Baru — Margo One SSO*\n\n"
            . "Halo *{$userName}*, terdeteksi sesi login baru ke akun Anda:\n"
            . "• Aplikasi  : *{$appName}*\n"
            . "• Waktu     : *" . date('d/m/Y H:i') . " WIB*\n"
            . "• Alamat IP : `{$ip}`\n"
            . "• Perangkat : {$device}\n\n"
            . 'Jika ini bukan Anda, segera tekan tombol di bawah untuk memutus sesi (Single Logout) & mengganti sandi.';

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'cta_url',
            [
                'header'      => '🛡️ Peringatan Keamanan SSO',
                'body'        => $body,
                'footer'      => 'Margo One SSO · Guardian Dome Protected',
                'button_text' => '🔐 Kelola Sesi SSO',
                'url'         => $manageUrl,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Peringatan login SSO dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    private function handleSsoAgendaNotif(array $data, bool $sendNow): array
    {
        $recipients  = (array)($data['recipients'] ?? []);
        $title       = trim((string)($data['title'] ?? 'Agenda Sekolah'));
        $dateLabel   = trim((string)($data['date_label'] ?? date('d/m/Y')));
        $description = trim((string)($data['description'] ?? ''));
        $ssoPub      = rtrim((string)wa_get_setting('sso_public_url', SSO_PUBLIC_URL, $this->pdo), '/');
        $agendaUrl   = trim((string)($data['agenda_url'] ?? ($ssoPub . '/agenda')));

        if ($recipients === []) {
            return ['success' => false, 'http_status' => 422, 'message' => 'Daftar recipients kosong.', 'data' => []];
        }

        $body = "🗓️ *Agenda & Kaldik Terpadu — Margo One*\n\n"
            . "• Agenda  : *{$title}*\n"
            . "• Tanggal : *{$dateLabel}*\n"
            . ($description !== '' ? "• Catatan : {$description}\n" : '')
            . "\nTekan tombol di bawah ini untuk melihat kalender Masehi/Hijriyah lengkap di Margo One.";

        $res = $this->broadcastEngine->enqueuePriorityNotification(
            $recipients,
            'cta_url',
            [
                'header'      => '🗓️ Agenda Margo One SSO',
                'body'        => $body,
                'footer'      => 'Margo One · Agenda & Kaldik Sekolah',
                'button_text' => '🗓️ Buka Agenda Margo One',
                'url'         => $agendaUrl,
            ],
            $sendNow
        );

        return [
            'success'     => true,
            'http_status' => 200,
            'message'     => "Notifikasi agenda Margo One dikirim ke {$res['queued']} penerima.",
            'data'        => $res,
        ];
    }

    /**
     * Simpan peta tombol ke wa_sessions penerima notifikasi agar klik tombol/Poll MD Bridge
     * langsung terpetakan ke action ID yang tepat tanpa ketik manual
     */
    private function primeRecipientsButtonMap(array $recipients, array $buttons, string $state): void
    {
        $map = [];
        foreach ($buttons as $b) {
            if (!empty($b['id']) && !empty($b['title'])) {
                $map[] = ['id' => (string)$b['id'], 'title' => (string)$b['title']];
            }
        }
        $ctx = json_encode(['last_button_map' => $map], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $exp = date('Y-m-d H:i:s', time() + 86400);

        $stmt = $this->pdo->prepare(
            'INSERT INTO wa_sessions (phone_e164, current_state, context_json, expires_at)
             VALUES (:phone, :st, :ctx, :exp)
             ON DUPLICATE KEY UPDATE current_state = VALUES(current_state), context_json = VALUES(context_json), expires_at = VALUES(expires_at)'
        );
        foreach ($recipients as $r) {
            $phone = wa_normalize_phone(is_array($r) ? (string)($r['phone'] ?? $r['jid'] ?? '') : (string)$r);
            if ($phone !== '') {
                $stmt->execute([':phone' => $phone, ':st' => $state, ':ctx' => $ctx, ':exp' => $exp]);
            }
        }
    }
}
