package com.zafian.pos;
import java.util.Collections;
final class PrintRun {
 enum Result { SENT, UNKNOWN, NOT_SENT }
 interface Link { void connect() throws Exception; void write(byte[] data) throws Exception; void close(); }
 interface Stage { void sending(); }
 static Result run(Link link,byte[] bytes,Stage stage){
  boolean started=false;
  try{
   PrinterSafety.validate(1,Collections.singletonList(bytes));
   link.connect();
   stage.sending();
   started=true;
   PrinterSafety.sendOnce(Collections.singletonList(bytes),link::write);
   return Result.SENT;
  }catch(Exception e){return started?Result.UNKNOWN:Result.NOT_SENT;}
  finally{try{link.close();}catch(Exception ignored){}}
 }
}
