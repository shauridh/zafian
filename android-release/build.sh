#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${ANDROID_JAR:?Official SDK34 android.jar}"
: "${BUILD_TOOLS:?Build Tools 34.0.0}"
: "${ECJ_JAR:?ECJ 3.40.0}"
: "${WEBKIT_JAR:?AndroidX WebKit 1.10.0 classes.jar}"
: "${CORE_PAIR_JAR:?AndroidX Core 1.1.0 Pair only jar}"
: "${ANNOTATION_JAR:?AndroidX annotation 1.2.0 jar}"
: "${RELEASE_KEYSTORE:?Dedicated RELEASE signing key, kept outside source}"
: "${RELEASE_KEYSTORE_PASSWORD:?Dedicated RELEASE key password}"
export RELEASE_KEYSTORE_PASSWORD
mkdir -p build/framework build/classes build/tests build/dex build/bootstrap-src
# The release capability is injected from a private environment variable only. Never archive build/.
python3 - <<'PY_INVITE'
import os,re,pathlib
value=os.environ.get("ZAFIAN_BOOTSTRAP_INVITE","")
if not re.fullmatch(r"[A-Za-z0-9_-]{43}",value): raise SystemExit("A valid private install invitation is required.")
path=pathlib.Path("build/bootstrap-src/InstallInvitation.java")
path.write_text('package com.zafian.pos; final class InstallInvitation { static final String VALUE="'+value+'"; }\n'); path.chmod(0o600)
PY_INVITE
unset ZAFIAN_BOOTSTRAP_INVITE
python3 - "$ANDROID_JAR" <<'PY'
import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z,zipfile.ZipFile("build/framework/android-only.jar","w",zipfile.ZIP_DEFLATED) as o:
 for i in z.infolist():
  if not i.filename.startswith(("java/","javax/","org/w3c/","org/xml/","org/ietf/","sun/","jdk/")):o.writestr(i,z.read(i.filename))
PY
java -jar "$ECJ_JAR" -17 -proc:none -classpath "build/framework/android-only.jar:$WEBKIT_JAR:$CORE_PAIR_JAR:$ANNOTATION_JAR" -d build/classes src/com/zafian/pos/*.java build/bootstrap-src/InstallInvitation.java
java -jar "$ECJ_JAR" -17 -proc:none -d build/tests src/com/zafian/pos/PrinterSafety.java tests/com/zafian/pos/PrinterSafetyTest.java
java -cp build/tests com.zafian.pos.PrinterSafetyTest
node tests/facade-check.cjs
"$BUILD_TOOLS/aapt2" compile --dir res -o build/resources.zip
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest AndroidManifest.xml -o build/unsigned-res.apk build/resources.zip
"$BUILD_TOOLS/d8" --min-api 26 --lib "$ANDROID_JAR" --output build/dex $(find build/classes -name '*.class') "$WEBKIT_JAR" "$CORE_PAIR_JAR" "$ANNOTATION_JAR"
cp build/unsigned-res.apk build/unsigned.apk
(cd build/dex && zip -q ../unsigned.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk
"$BUILD_TOOLS/apksigner" sign --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --ks "$RELEASE_KEYSTORE" --ks-key-alias zafian-pos-release --ks-pass env:RELEASE_KEYSTORE_PASSWORD --key-pass env:RELEASE_KEYSTORE_PASSWORD --out build/Zafian-POS.apk build/aligned.apk
"$BUILD_TOOLS/apksigner" verify --verbose --print-certs build/Zafian-POS.apk
"$BUILD_TOOLS/zipalign" -c -v 4 build/Zafian-POS.apk
"$BUILD_TOOLS/aapt" dump badging build/Zafian-POS.apk
"$BUILD_TOOLS/aapt" dump permissions build/Zafian-POS.apk
sha256sum build/Zafian-POS.apk
