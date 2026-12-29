package com.zafian.pos;

/** Hide only duplicated informational deployment chrome in the private Android shell. */
final class CompactCashierChrome {
 static final String SCRIPT =
  "(function(){if(window.top!==window.self)return;function apply(){if(!document.head)return false;if(document.getElementById('zafian-native-chrome'))return true;var s=document.createElement('style');s.id='zafian-native-chrome';s.textContent='aside.sites-stage-banner:not(:has(button)){display:none!important}';document.head.appendChild(s);return true;}if(!apply()){var o=new MutationObserver(function(){if(apply())o.disconnect()});o.observe(document,{childList:true,subtree:true});}})();";
}
