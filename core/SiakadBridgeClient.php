<?php
declare(strict_types=1);

/**
 * ==============================================================================
 * ILMUNA WA BOT — ILMUNA SIAKAD API BRIDGE CLIENT (HMAC-SHA256)
 * ==============================================================================
 * Klien server-to-server bertanda tangan HMAC-SHA256 menuju Ilmuna SIAKAD
 * (`https://siakad.ilmuna.my.id/api/wa-bridge.php`) untuk:
 * 1. Ringkasan Tagihan & Mutasi Pembayaran GSM (Gerakan Sekolah Mengaji)
 * 2. Rekap Absensi Harian Gerbang (Kiosk QR / USB / RFID / ACS ACR122U)
 * 3. Ringkasan E-Rapor & Kenaikan Kelas SIAKAD
 * Kompatibel penuh PHP 7.4+ hingga PHP 8.3+.
 * ==============================================================================
 */

class SiakadBridgeClient
{
    private PDO $pdo;
    private string $baseUrl;
    private string $publicKey;
    private string $hmacSecret;
    private int $timeoutSec;

    /** @var callable|null */
    private $httpClient;

    public function __construct(?PDO $pdo = null, array $config = [], ?callable $httpClient = null)
    {
        $this->pdo        = $pdo ?? getDBConnection();
        $this->baseUrl    = rtrim((string)($config['base_url'] ?? wa_get_setting('siakad_api_base_url', SIAKAD_API_BASE_URL, $this->pdo)), '/');
        $this->publicKey  = (string)($config['public_key'] ?? WA_BRIDGE_PUBLIC_KEY);
        $this->hmacSecret = (string)($config['hmac_secret'] ?? SIAKAD_HMAC_SECRET);
        $this->timeoutSec = (int)($config['timeout'] ?? 6);
        $this->httpClient = $httpClient;
    }

    /**
     * 1. Ringkasan Tagihan & Mutasi Pembayaran GSM Bulanan (Gerakan Sekolah Mengaji)
     */
    public function getGsmSummary(int $studentId, ?string $parentPhone = null): array
    {
        return $this->call('gsm_summary', [
            'student_id'   => $studentId,
            'parent_phone' => $parentPhone !== null ? wa_normalize_phone($parentPhone) : '',
        ]);
    }

    /**
     * 2. Rekap Absensi Harian Gerbang (Kiosk QR / RFID / ACR122U & Surat Terlambat)
     */
    public function getDailyAttendance(int $studentId, int $days = 7): array
    {
        return $this->call('daily_attendance', [
            'student_id' => $studentId,
            'days'       => max(1, min(31, $days)),
        ]);
    }

    /**
     * 3. Ringkasan E-Rapor Semester & Status Kenaikan Kelas SIAKAD
     */
    public function getEraporSummary(int $studentId): array
    {
        return $this->call('erapor_summary', [
            'student_id' => $studentId,
        ]);
    }

    public function call(string $action, array $params = []): array
    {
        $url     = $this->baseUrl . '/api/wa-bridge.php';
        $payload = array_merge(['action' => $action], $params);
        $rawBody = (string)json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        $hmacHeaders = wa_sign_hmac($rawBody, $this->hmacSecret);
        $hmacHeaders['X-Ilmuna-Key'] = $this->publicKey;

        $httpHeaders = [
            'Content-Type: application/json; charset=utf-8',
            'Accept: application/json',
            'X-Ilmuna-Key: ' . $hmacHeaders['X-Ilmuna-Key'],
            'X-Ilmuna-Timestamp: ' . $hmacHeaders['X-Ilmuna-Timestamp'],
            'X-Ilmuna-Signature: ' . $hmacHeaders['X-Ilmuna-Signature'],
        ];

        $resp    = $this->executeHttp($url, $httpHeaders, $rawBody);
        $decoded = is_array($resp['data']) ? $resp['data'] : [];
        $success = $resp['ok'] && (bool)($decoded['success'] ?? false);
        $message = (string)($decoded['message'] ?? $resp['error'] ?? ($success ? 'OK' : 'SIAKAD belum merespon'));
        $data    = is_array($decoded['data'] ?? null) ? $decoded['data'] : [];

        wa_log_sync(
            $this->pdo,
            'wa_to_learn',
            'siakad:' . $action,
            $resp['http_status'],
            mb_substr($rawBody, 0, 500, 'UTF-8'),
            mb_substr($success ? $message : ('ERR: ' . $message), 0, 500, 'UTF-8')
        );

        return [
            'success'     => $success,
            'http_status' => $resp['http_status'],
            'message'     => $message,
            'data'        => $data,
        ];
    }

    private function executeHttp(string $url, array $headers, string $rawBody): array
    {
        if ($this->httpClient !== null) {
            return ($this->httpClient)('POST', $url, $headers, $rawBody);
        }

        if (!function_exists('curl_init')) {
            return ['ok' => false, 'http_status' => 0, 'data' => null, 'error' => 'Ekstensi PHP cURL tidak aktif.'];
        }

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $rawBody,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT        => $this->timeoutSec,
        ]);

        $body = curl_exec($ch);
        $err  = curl_error($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($body === false) {
            return ['ok' => false, 'http_status' => 0, 'data' => null, 'error' => 'cURL error: ' . $err];
        }

        $decoded = json_decode((string)$body, true);
        return [
            'ok'          => $code >= 200 && $code < 300,
            'http_status' => $code,
            'data'        => is_array($decoded) ? $decoded : null,
            'error'       => $code >= 200 && $code < 300 ? null : "HTTP {$code}",
        ];
    }
}
