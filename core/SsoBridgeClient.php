<?php
declare(strict_types=1);

/**
 * ==============================================================================
 * ILMUNA WA BOT — MARGO ONE SSO API BRIDGE CLIENT (HMAC-SHA256)
 * ==============================================================================
 * Klien server-to-server bertanda tangan HMAC-SHA256 menuju Margo One SSO
 * (`https://margo-one.ilmuna.my.id/api/sso/wa-bridge.php`) untuk:
 * 1. Agenda Terpadu & Sinkronisasi Kaldik (`margo_agenda`)
 * 2. Status Identitas & Aplikasi Tertaut Margo One SSO
 * Kompatibel penuh PHP 7.4+ hingga PHP 8.3+.
 * ==============================================================================
 */

class SsoBridgeClient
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
        $this->baseUrl    = rtrim((string)($config['base_url'] ?? wa_get_setting('sso_api_base_url', SSO_API_BASE_URL, $this->pdo)), '/');
        $this->publicKey  = (string)($config['public_key'] ?? WA_BRIDGE_PUBLIC_KEY);
        $this->hmacSecret = (string)($config['hmac_secret'] ?? SSO_HMAC_SECRET);
        $this->timeoutSec = (int)($config['timeout'] ?? 6);
        $this->httpClient = $httpClient;
    }

    /**
     * 1. Ambil daftar Agenda & Kaldik mendatang dari Margo One Agenda
     */
    public function getUpcomingAgenda(string $role = 'all', ?int $kelasId = null, int $daysAhead = 7): array
    {
        return $this->call('upcoming_agenda', [
            'role'       => $role,
            'kelas_id'   => $kelasId,
            'days_ahead' => max(1, min(30, $daysAhead)),
        ]);
    }

    /**
     * 2. Cek status identitas & daftar sesi/aplikasi tertaut Margo One SSO
     */
    public function getAccountStatus(string $phoneE164): array
    {
        return $this->call('account_status', [
            'phone_e164' => wa_normalize_phone($phoneE164),
        ]);
    }

    public function call(string $action, array $params = []): array
    {
        $url     = $this->baseUrl . '/api/sso/wa-bridge.php';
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
        $message = (string)($decoded['message'] ?? $resp['error'] ?? ($success ? 'OK' : 'Margo One SSO belum merespon'));
        $data    = is_array($decoded['data'] ?? null) ? $decoded['data'] : [];

        wa_log_sync(
            $this->pdo,
            'wa_to_learn',
            'sso:' . $action,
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
