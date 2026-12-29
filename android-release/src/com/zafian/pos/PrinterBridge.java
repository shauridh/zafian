package com.zafian.pos;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Production paired Classic/SPP transport; proven tester connection/write path. */
final class PrinterBridge {
 interface Reply { void send(JSONObject data); }
 static final int REQ_CONNECT=2001;
 private final Activity activity;
 private final BluetoothAdapter adapter;
 private final SharedPreferences prefs;
 private final Handler main=new Handler(Looper.getMainLooper());
 private final PrinterSafety.Gate gate=new PrinterSafety.Gate();
 private volatile ClassicLink link;
 private volatile String savedAddress,savedName;
 private volatile boolean destroyed;
 private AlertDialog picker;
 PrinterBridge(Activity activity){
  this.activity=activity;
  BluetoothManager manager=(BluetoothManager)activity.getSystemService(Context.BLUETOOTH_SERVICE);
  adapter=manager==null?null:manager.getAdapter();
  prefs=activity.getSharedPreferences("zafian_paired_printer",Context.MODE_PRIVATE);
  savedAddress=prefs.getString("address",null);savedName=prefs.getString("name",null);
 }
 private boolean allowed(){return Build.VERSION.SDK_INT<31||activity.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)==PackageManager.PERMISSION_GRANTED;}
 private String unavailable(){
  if(adapter==null)return "Bluetooth tidak tersedia.";
  if(!allowed()){main.post(()->activity.requestPermissions(new String[]{Manifest.permission.BLUETOOTH_CONNECT},REQ_CONNECT));return "Izinkan Perangkat sekitar di Android, lalu coba kembali.";}
  try{if(!adapter.isEnabled())return "Bluetooth mati. Nyalakan lewat pengaturan Android.";}
  catch(SecurityException e){return "Izin Bluetooth tidak tersedia.";}
  return null;
 }
 JSONObject status(){
  JSONObject out=new JSONObject();
  try{ClassicLink current=link;out.put("connected",allowed()&&current!=null&&current.connected());out.put("deviceName",savedName==null?JSONObject.NULL:savedName);out.put("transport","classic");}
  catch(Exception ignored){}
  return out;
 }
 private void answer(Reply cb,boolean ok,String error,String result){
  JSONObject out=status();
  try{out.put("ok",ok);if(error!=null)out.put("error",error);if(result!=null)out.put("result",result);}catch(Exception ignored){}
  main.post(()->{if(!destroyed)try{cb.send(out);}catch(Exception ignored){/* Navigated away, no retry. */}});
 }
 private boolean begin(Reply cb){
  if(destroyed||!gate.begin()){answer(cb,false,PrinterSafety.BUSY,"NOT_SENT");return false;}
  return true;
 }
 private List<BluetoothDevice> paired(){
  List<BluetoothDevice> items=new ArrayList<>();
  for(BluetoothDevice device:adapter.getBondedDevices())if(device.getType()!=BluetoothDevice.DEVICE_TYPE_LE)items.add(device);
  items.sort(Comparator.comparing(d->name(d).toLowerCase(java.util.Locale.ROOT)));
  return items;
 }
 private static String name(BluetoothDevice d){String n=d.getName();return n==null||n.trim().isEmpty()?"Printer tanpa nama":n;}
 private void closeLink(){ClassicLink old=link;link=null;if(old!=null)old.close();}
 private BluetoothDevice savedDevice() throws IOException{
  if(savedAddress==null)throw new IOException("Belum ada printer tersimpan. Pasangkan RPP02N di Android lalu pilih Cari & pasangkan.");
  for(BluetoothDevice d:paired())if(savedAddress.equals(d.getAddress()))return d;
  throw new IOException("Printer tersimpan tidak lagi dipasangkan. Pasangkan ulang melalui Bluetooth Android.");
 }
 private void connect(BluetoothDevice d) throws Exception{
  closeLink();
  if(destroyed)throw new IOException("Aplikasi ditutup.");
  ClassicLink fresh=new ClassicLink(d);link=fresh;
  fresh.connect();
  if(destroyed){fresh.close();throw new IOException("Aplikasi ditutup.");}
 }
 private void remember(BluetoothDevice d) throws IOException{
  String address=d.getAddress(),deviceName=name(d);
  if(!prefs.edit().putString("address",address).putString("name",deviceName).commit())throw new IOException("Penyimpanan printer gagal.");
  savedAddress=address;savedName=deviceName;
 }
 void pair(Reply cb){
  if(!begin(cb))return;
  String reason=unavailable();if(reason!=null){gate.end();answer(cb,false,reason,"NOT_SENT");return;}
  try{
   List<BluetoothDevice> items=paired();
   if(items.isEmpty()){gate.end();answer(cb,false,"Belum ada perangkat Classic terpasang. Pasangkan RPP02N di pengaturan Bluetooth Android.","NOT_SENT");return;}
   String[] labels=new String[items.size()];
   for(int i=0;i<items.size();i++)labels[i]=name(items.get(i))+" · "+items.get(i).getAddress();
   final boolean[] decided={false};
   picker=new AlertDialog.Builder(activity).setTitle("Pilih RPP02N").setItems(labels,(dialog,index)->{
    decided[0]=true;BluetoothDevice d=items.get(index);
    new Thread(()->{
     try{connect(d);remember(d);answer(cb,true,null,null);}
     catch(Exception e){closeLink();answer(cb,false,"Koneksi printer belum berhasil. Cek RPP02N dan pairing Android.","NOT_SENT");}
     finally{gate.end();}
    },"zafian-pair").start();
   }).setNegativeButton("Batal",null).create();
   AlertDialog dialog=picker;
   dialog.setOnDismissListener(d->{if(!decided[0]){gate.end();answer(cb,false,"Pemilihan printer dibatalkan.","NOT_SENT");}if(picker==dialog)picker=null;});
   dialog.show();main.postDelayed(()->{if(dialog.isShowing())dialog.dismiss();},50_000L);
  }catch(Exception e){gate.end();answer(cb,false,"Daftar Bluetooth tidak dapat dibaca.","NOT_SENT");}
 }
 void reconnect(Reply cb){
  if(!begin(cb))return;
  String reason=unavailable();if(reason!=null){gate.end();answer(cb,false,reason,"NOT_SENT");return;}
  new Thread(()->{
   try{connect(savedDevice());answer(cb,true,null,null);}
   catch(Exception e){closeLink();answer(cb,false,"Koneksi printer belum berhasil. Cek pairing, atau pilih printer kembali.","NOT_SENT");}
   finally{gate.end();}
  },"zafian-reconnect").start();
 }
 void disconnect(Reply cb){
  if(!begin(cb))return;
  new Thread(()->{try{closeLink();answer(cb,true,null,null);}finally{gate.end();}},"zafian-disconnect").start();
 }
 void print(String raw,Reply cb){
  if(raw==null||raw.length()>PrinterSafety.MAX_JSON_CHARS){answer(cb,false,"Payload struk terlalu besar.","NOT_SENT");return;}
  if(!begin(cb))return;
  String reason=unavailable();if(reason!=null){gate.end();answer(cb,false,reason,"NOT_SENT");return;}
  new Thread(()->{
   boolean started=false;
   try{
    JSONObject body=new JSONObject(raw);Object number=body.get("copies");
    if(!(number instanceof Number)||((Number)number).doubleValue()!=((Number)number).intValue())throw new IOException("Jumlah salinan struk tidak valid.");
    int copies=((Number)number).intValue();JSONArray payloads=body.getJSONArray("payloads");
    if(copies<1||copies>PrinterSafety.MAX_COPIES||payloads.length()!=copies)throw new IOException("Jumlah salinan struk tidak valid.");
    List<byte[]> bytes=new ArrayList<>();
    for(int i=0;i<copies;i++){Object value=payloads.get(i);if(!(value instanceof String))throw new IOException("Payload struk tidak valid.");bytes.add(Base64.decode((String)value,Base64.NO_WRAP));}
    PrinterSafety.validate(copies,bytes);
    ClassicLink current=link;
    if(current==null||!current.connected()){connect(savedDevice());current=link;}
    if(current==null||!current.connected()||destroyed)throw new IOException("Koneksi printer belum berhasil.");
    started=true;
    PrinterSafety.sendOnce(bytes,current::write);
    closeLink();
    answer(cb,true,null,"SENT");
   }catch(Exception error){
    closeLink();
    // No retry/fallback; never echo receipt or Bluetooth payload in errors.
    answer(cb,false,started?PrinterSafety.UNKNOWN:"Belum mengirim struk. Periksa pairing, koneksi, dan ukuran struk.",""+(started?"UNKNOWN":"NOT_SENT"));
   }finally{gate.end();}
  },"zafian-print").start();
 }
 void destroy(){
  destroyed=true;if(picker!=null)picker.dismiss();
  new Thread(this::closeLink,"zafian-close").start();
 }
}
