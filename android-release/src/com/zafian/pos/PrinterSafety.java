package com.zafian.pos;

import java.io.IOException;
import java.net.URI;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** Android-independent policy; a submitted write is never automatically replayed. */
final class PrinterSafety {
    static final int MAX_COPIES = 3;
    static final int MAX_BYTES = 16 * 1024;
    static final int MAX_JSON_CHARS = 24 * 1024;
    static final String UNKNOWN = "Hasil cetak tidak pasti. Cek kertas printer. Jika perlu cetak ulang STRUK YANG SAMA secara manual; jangan buat penjualan baru.";
    static final String BUSY = "Printer masih mengerjakan permintaan sebelumnya. Tunggu dan cek kertas; jangan cetak ulang dahulu.";

    static String httpsOrigin(String value) {
        try {
            URI uri = URI.create(value);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
                    uri.getRawUserInfo() != null || uri.getPort() > 65535) return null;
            int port = uri.getPort() == -1 ? 443 : uri.getPort();
            if (port < 1) return null;
            return "https://" + uri.getHost().toLowerCase(java.util.Locale.ROOT) + (port == 443 ? "" : ":" + port);
        } catch (IllegalArgumentException | NullPointerException ex) { return null; }
    }

    static boolean trusted(String expected, String candidate) {
        return expected != null && expected.equals(httpsOrigin(candidate));
    }

    static void validate(int copies, List<byte[]> payloads) throws IOException {
        if (copies < 1 || copies > MAX_COPIES || payloads.size() != copies)
            throw new IOException("Jumlah salinan struk tidak valid.");
        int total = 0;
        for (byte[] bytes : payloads) {
            if (bytes == null || bytes.length == 0 || bytes.length > MAX_BYTES - total)
                throw new IOException("Ukuran struk tidak valid (maksimum 16 KB total).");
            total += bytes.length;
        }
    }

    interface Write { void send(byte[] bytes) throws Exception; }
    static void sendOnce(List<byte[]> payloads, Write target) throws IOException {
        for (byte[] bytes : payloads) {
            try { target.send(bytes); }
            catch (Exception e) { throw new IOException(UNKNOWN, e); }
        }
    }
    static final class Gate {
        private final AtomicBoolean active = new AtomicBoolean();
        boolean begin() { return active.compareAndSet(false, true); }
        boolean isActive() { return active.get(); }
        void end() { active.set(false); }
    }
}
