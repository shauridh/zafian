package com.zafian.pos;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;
import java.util.Collections;

/** Original Zafian Java/WebView shell, isolated STAGING target and scoped native bridge. */
public final class MainActivity extends Activity {
 static final String SITE="https://sabana-pos.zafian.workers.dev";
 private static final String ORIGIN=PrinterSafety.httpsOrigin(SITE);
 private static final int REQUEST_FILE=2002;
 private WebView webView;
 private PrinterBridge printer;
 private ValueCallback<Uri[]> fileCallback;
 private TextView state;
 private boolean secureBridge,externalPrompt;
 private boolean destroyed;

 @Override protected void onCreate(Bundle saved){
  super.onCreate(saved);
  LinearLayout root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(0xFFFFF7F0);
  state=new TextView(this);state.setTextColor(0xFF9B2118);state.setTextSize(13);state.setPadding(dp(12),dp(8),dp(12),dp(8));state.setVisibility(android.view.View.GONE);root.addView(state);
  webView=new WebView(this);webView.setBackgroundColor(Color.WHITE);root.addView(webView,new LinearLayout.LayoutParams(-1,0,1f));setContentView(root);
  getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

  WebSettings settings=webView.getSettings();
  settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setDatabaseEnabled(true);
  settings.setAllowFileAccess(false);settings.setAllowContentAccess(true); // authorized Android file chooser
  settings.setUseWideViewPort(true);settings.setLoadWithOverviewMode(false);
  settings.setMediaPlaybackRequiresUserGesture(true);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
  settings.setJavaScriptCanOpenWindowsAutomatically(false);settings.setSupportMultipleWindows(false);
  // Owner WebView uses its own normal first-party session. No cookie sharing/injection.
  CookieManager.getInstance().setAcceptCookie(true);
  CookieManager.getInstance().setAcceptThirdPartyCookies(webView,false); // same-origin owner-code session only
  settings.setUserAgentString(settings.getUserAgentString()+" ZafianPOSAndroid/1.1.0");
  printer=new PrinterBridge(this);
  secureBridge=WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)&&WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
  if(secureBridge){
   WebViewCompat.addWebMessageListener(webView,"SabanaScopedNative",Collections.singleton(ORIGIN),(view,message,sourceOrigin,isMainFrame,replyProxy)->{
    if(destroyed||!isMainFrame||sourceOrigin==null||!PrinterSafety.trusted(ORIGIN,sourceOrigin.toString()))return;
    String raw=message.getData();if(raw==null||raw.length()>PrinterSafety.MAX_JSON_CHARS+1024)return;
    try{
     JSONObject cmd=new JSONObject(raw);String id=cmd.optString("id"),method=cmd.optString("method");
     if(!id.matches("[A-Za-z0-9_-]{1,100}"))return;
     // Reply on the original document's scoped channel; never evaluate global JS or route to a new page.
     PrinterBridge.Reply reply=data->{try{
      if(!destroyed)replyProxy.postMessage(new JSONObject().put("id",id).put("payload",data.toString()).toString());
     }catch(Exception ignored){}};
     switch(method){
      case "status":reply.send(printer.status());break;
      case "pair":printer.pair(reply);break;
      case "reconnect":printer.reconnect(reply);break;
      case "disconnect":printer.disconnect(reply);break;
      case "print":printer.print(cmd.optString("payload"),reply);break;
      default:break;
     }
    }catch(Exception ignored){/* malformed command never executed */}
   });
   WebViewCompat.addWebMessageListener(webView,"SabanaDeviceActivation",Collections.singleton(ORIGIN),(view,message,sourceOrigin,isMainFrame,replyProxy)->{
    if(destroyed||!isMainFrame||sourceOrigin==null||!PrinterSafety.trusted(ORIGIN,sourceOrigin.toString()))return;
    String raw=message.getData();if(raw==null||raw.length()>256)return;
    try{
     JSONObject cmd=new JSONObject(raw);String id=cmd.optString("id"),op=cmd.optString("op");
     if(!id.matches("[A-Za-z0-9_-]{1,100}"))return;
     android.content.SharedPreferences prefs=getSharedPreferences("device_enrollment",MODE_PRIVATE);
     JSONObject reply=new JSONObject().put("id",id);
     if("get".equals(op)){String t=InstallInvitation.VALUE;reply.put("invite",!prefs.getBoolean("ack",false)&&t.matches("[A-Za-z0-9_-]{43}")?t:JSONObject.NULL);}
     else if("ack".equals(op)){CookieManager.getInstance().flush();reply.put("ok",prefs.edit().putBoolean("ack",true).commit());}
     else return;
     replyProxy.postMessage(reply.toString());
    }catch(Exception ignored){}
   });
   WebViewCompat.addDocumentStartJavaScript(webView,PrinterFacade.SCRIPT,Collections.singleton(ORIGIN));
   // Only this exact private native app hides the duplicate read-only deployment banner.
   // Buttons in the banner (if setup ever requires one) remain visible. Browser owner controls remain untouched.
   WebViewCompat.addDocumentStartJavaScript(webView,CompactCashierChrome.SCRIPT,Collections.singleton(ORIGIN));
  }else showError("WebView belum mendukung printer native yang aman. Perbarui Android System WebView. Tekan pesan ini untuk membuka situs di browser.");

  webView.setWebViewClient(new WebViewClient(){
   @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
    Uri uri=request.getUrl();boolean trusted=PrinterSafety.trusted(ORIGIN,uri.toString());
    if(!request.isForMainFrame())return !trusted;
    if(trusted)return false;
    offerExternal(uri);return true;
   }
   @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap ignored){
    if(!PrinterSafety.trusted(ORIGIN,url)){
     view.stopLoading();offerExternal(Uri.parse(url));
    }
   }
   @Override public void onPageFinished(WebView view,String url){
    if(PrinterSafety.trusted(ORIGIN,url)){CookieManager.getInstance().flush();state.setVisibility(android.view.View.GONE);}
   }
   @Override public void onReceivedSslError(WebView view,SslErrorHandler handler,SslError error){
    handler.cancel();showError("Koneksi keamanan HTTPS gagal. Tidak dilanjutkan.");
   }
  });
  webView.setWebChromeClient(new WebChromeClient(){
   @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
   @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
    if(!PrinterSafety.trusted(ORIGIN,view.getUrl()))return false;
    if(fileCallback!=null)fileCallback.onReceiveValue(null);fileCallback=callback;
    try{startActivityForResult(params.createIntent(),REQUEST_FILE);return true;}
    catch(Exception e){fileCallback=null;Toast.makeText(MainActivity.this,"Pemilih file tidak tersedia.",Toast.LENGTH_LONG).show();return false;}
   }
  });
  if(secureBridge)webView.loadUrl(SITE);
 }
 private int dp(float n){return Math.round(getResources().getDisplayMetrics().density*n);}
 private void showError(String message){state.setText(message);state.setVisibility(android.view.View.VISIBLE);state.setOnClickListener(v->{if(!secureBridge)openExternal(Uri.parse(SITE));});}
 private void openExternal(Uri uri){
  if(uri==null||!"https".equalsIgnoreCase(uri.getScheme())||uri.getHost()==null)return;
  try{startActivity(new Intent(Intent.ACTION_VIEW,uri));}catch(Exception e){Toast.makeText(this,"Browser tidak tersedia.",Toast.LENGTH_LONG).show();}
 }
 private void offerExternal(Uri uri){
  if(externalPrompt||destroyed)return;
  if(uri==null||!"https".equalsIgnoreCase(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null){showError("Tautan non-HTTPS atau tidak valid diblokir.");return;}
  externalPrompt=true;

  AlertDialog dialog=new AlertDialog.Builder(this).setTitle("Buka halaman di browser?")
   .setMessage("Tujuan: "+uri.getHost()+"\nPortal ini memakai login kode pemilik di situs yang sama. Jangan masukkan kode ke domain lain. Sesi browser tidak otomatis masuk ke WebView. Tautan luar tidak memiliki bridge printer.")
   .setPositiveButton("Buka browser",(d,w)->openExternal(uri)).setNegativeButton("Batal",null).create();
  dialog.setOnDismissListener(d->externalPrompt=false);dialog.show();
 }
 @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
  if(requestCode==REQUEST_FILE){if(fileCallback!=null){fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));fileCallback=null;}return;}
  super.onActivityResult(requestCode,resultCode,data);
 }
 @SuppressWarnings("deprecation") @Override public void onBackPressed(){if(webView!=null&&webView.canGoBack())webView.goBack();else super.onBackPressed();}
 @Override protected void onPause(){CookieManager.getInstance().flush();super.onPause();}
 @Override protected void onDestroy(){
  destroyed=true;if(printer!=null)printer.destroy();
  if(fileCallback!=null){fileCallback.onReceiveValue(null);fileCallback=null;}
  if(webView!=null){if(secureBridge){WebViewCompat.removeWebMessageListener(webView,"SabanaScopedNative");WebViewCompat.removeWebMessageListener(webView,"SabanaDeviceActivation");}webView.destroy();}
  super.onDestroy();
 }
}
