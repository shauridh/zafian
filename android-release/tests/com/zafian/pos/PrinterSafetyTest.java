package com.zafian.pos;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
public final class PrinterSafetyTest {
  static int checks;
  static void check(boolean yes, String label){checks++;if(!yes)throw new AssertionError(label);}
  interface Action{void run()throws Exception;}
  static void rejects(Action f,String label)throws Exception{try{f.run();throw new AssertionError(label);}catch(IOException expected){checks++;}}
  public static void main(String[] args)throws Exception {
    String origin=PrinterSafety.httpsOrigin("https://sabana-pos.zafian.workers.dev/path");
    check("https://sabana-pos.zafian.workers.dev".equals(origin),"canonical");
    check(PrinterSafety.trusted(origin,"https://SABANA-POS.ZAFIAN.WORKERS.DEV:443/a"),"case port");
    for(String bad:List.of("http://sabana-pos.zafian.workers.dev","https://sabana-pos.zafian.workers.dev:444","https://evil.example","https://sabana-pos.zafian.workers.dev.evil.example","https://evil@sabana-pos.zafian.workers.dev","file:///tmp","javascript:alert(1)","https://sabana-pos.zafian.workers.dev:0","https://sabana-pos.zafian.workers.dev:65536","null"))
       check(!PrinterSafety.trusted(origin,bad),"deny invalid origin");
    check(PrinterSafety.httpsOrigin(null)==null,"missing origin");
    byte[] one={1},two={2},large=new byte[PrinterSafety.MAX_BYTES];
    PrinterSafety.validate(2,List.of(one,two));checks++;
    PrinterSafety.validate(1,List.of(large));checks++;
    rejects(()->PrinterSafety.validate(0,List.of()),"no copies");
    rejects(()->PrinterSafety.validate(4,List.of(one,one,one,one)),"too many");
    rejects(()->PrinterSafety.validate(2,List.of(one)),"mismatch");
    rejects(()->PrinterSafety.validate(1,List.of(new byte[0])),"empty");
    rejects(()->PrinterSafety.validate(2,List.of(large,one)),"too large");
    AtomicInteger calls=new AtomicInteger();
    PrinterSafety.sendOnce(List.of(one,two),x->calls.incrementAndGet());
    check(calls.get()==2,"each requested copy once");
    calls.set(0);
    try{
      PrinterSafety.sendOnce(List.of(one,two),x->{calls.incrementAndGet();throw new IOException("partial first payload");});
      throw new AssertionError("ambiguous exception");
    }catch(IOException e){check(e.getMessage().equals(PrinterSafety.UNKNOWN),"ambiguous status");}
    check(calls.get()==1,"no automatic replay or second copy after first partial");
    calls.set(0);
    rejects(()->PrinterSafety.sendOnce(List.of(one,two,one),x->{if(calls.incrementAndGet()==2)throw new IOException("partial second");}),"partial second");
    check(calls.get()==2,"no replay or third copy");
    PrinterSafety.Gate gate=new PrinterSafety.Gate();
    check(gate.begin(),"first gate");check(!gate.begin(),"concurrent gate rejects");gate.end();check(gate.begin(),"manual new request allowed");gate.end();
    System.out.println("PASS "+checks+" Android-independent origin, payload, no automatic reprint, single-flight policy checks");
  }
}
