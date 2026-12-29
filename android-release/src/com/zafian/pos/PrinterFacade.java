package com.zafian.pos;

/** Runs at document start on the trusted origin. No legacy unrestricted Java interface. */
final class PrinterFacade {
    static final String SCRIPT = """
        (function(){
          if(window.top!==window || !window.SabanaScopedNative || window.SabanaPrinter) return;
          const pending=new Map();
          let status={connected:false,deviceName:null,transport:"classic"},seq=0;
          const id=()=> 's-'+Date.now()+'-'+(++seq)+'-'+Math.random().toString(36).slice(2);
          const update=v=>{if(v && typeof v.connected==='boolean')status={connected:v.connected,deviceName:v.deviceName||null,transport:v.transport||null};};
          const refresh=()=>{try{window.SabanaScopedNative.postMessage(JSON.stringify({id:id(),method:'status'}))}catch(e){}};
          const settle=(key,raw)=>{try{const v=JSON.parse(raw);update(v);const entry=pending.get(key);if(!entry)return;pending.delete(key);clearTimeout(entry.timer);if(v.ok!==true||(entry.method==='print'&&v.result!=='SENT'))entry.reject(new Error(v.error||'Hasil printer tidak pasti; cek kertas sebelum cetak ulang.'));else entry.resolve(v);}catch(e){const entry=pending.get(key);if(entry){pending.delete(key);clearTimeout(entry.timer);entry.reject(new Error('Respons printer tidak valid; cek kertas sebelum cetak ulang.'));}}};
          // Replies arrive only over the originating scoped message port.
          window.SabanaScopedNative.onmessage=e=>{try{const v=JSON.parse(e.data);settle(v.id,v.payload)}catch(x){}};
          function send(method,args={}){
            return new Promise((resolve,reject)=>{
              const key=id();
              const timer=setTimeout(()=>{pending.delete(key);reject(new Error(method==='print'?'Hasil cetak tidak pasti. Tunggu dan cek kertas; jika perlu cetak ulang struk yang sama secara manual.':'Printer tidak merespons.'));},method==='print'?90000:60000);
              pending.set(key,{resolve,reject,timer,method});
              try{window.SabanaScopedNative.postMessage(JSON.stringify({id:key,method,...args}));}
              catch(e){clearTimeout(timer);pending.delete(key);reject(e);}
            });
          }
          window.SabanaPrinter={
            getStatus(){refresh();return {...status};},
            pair(){return send('pair');},
            reconnect(name=''){return send('reconnect',{name});},
            disconnect(){return send('disconnect');},
            sendReceipt(input){return send('print',{payload:JSON.stringify({payloads:input.payloads,copies:input.copies})});}
          };
          refresh();
        })();
        """;
}
