package com.zafian.pos;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Paired Classic/SPP only. No scan, no BLE, no automatic fallback or replay. */
final class ClassicLink implements PrintRun.Link {
 private static final UUID SPP=UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
 private static final ScheduledExecutorService TIMER=Executors.newSingleThreadScheduledExecutor(r->{Thread t=new Thread(r,"printer-deadline");t.setDaemon(true);return t;});
 private final BluetoothDevice device;
 private volatile BluetoothSocket socket;
 private volatile boolean closed;
 ClassicLink(BluetoothDevice device){this.device=device;}
 boolean connected(){BluetoothSocket s=socket;return !closed&&s!=null&&s.isConnected();}
 @Override public void connect() throws Exception {
  if(closed||device.getBondState()!=BluetoothDevice.BOND_BONDED)throw new IOException("Not paired");
  BluetoothSocket current=device.createRfcommSocketToServiceRecord(SPP);socket=current;
  if(closed){closeSocket(current);throw new IOException("Cancelled");}
  AtomicBoolean expired=new AtomicBoolean();
  ScheduledFuture<?> deadline=TIMER.schedule(()->{expired.set(true);closeSocket(current);},10,TimeUnit.SECONDS);
  try {current.connect();if(expired.get()||closed||!current.isConnected())throw new IOException("Connect not confirmed");}
  finally {deadline.cancel(false);}
 }
 @Override public void write(byte[] data) throws Exception {
  BluetoothSocket current=socket;
  if(closed||current==null||!current.isConnected())throw new IOException("Link unavailable");
  AtomicBoolean expired=new AtomicBoolean();
  ScheduledFuture<?> deadline=TIMER.schedule(()->{expired.set(true);closeSocket(current);},8,TimeUnit.SECONDS);
  try {
   OutputStream output=current.getOutputStream();
   for(int i=0;i<data.length;i+=128){
    if(expired.get()||closed)throw new IOException("Deadline");
    output.write(data,i,Math.min(128,data.length-i));output.flush();Thread.sleep(15);
   }
   if(expired.get()||closed)throw new IOException("Output uncertain");
  }finally{deadline.cancel(false);}
 }
 private static void closeSocket(BluetoothSocket s){if(s!=null)try{s.close();}catch(IOException ignored){}}
 @Override public void close(){closed=true;BluetoothSocket current=socket;socket=null;closeSocket(current);}
}
