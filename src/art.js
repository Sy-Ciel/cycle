/**
 * 面板里的图：子宫简笔画、卵子状态图标、周期日历、近期性行为小框。
 * 全部是“数据 → HTML/SVG 字符串”的纯函数，不依赖酒馆。
 */
const safe = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]);
function hasValue(v) {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  return s !== '' && s !== '无' && s !== '-' && s !== '—' && s !== '－';
}

// ---------- 解析面板里的数据行 ----------
const SPERM_LEVELS=[[80,'#4cc38a','高'],[50,'#e9b949','中'],[20,'#f08c4f','低'],[1,'#e25d75','微弱']];
function parseSperm(text){
if(!hasValue(text)) return [];
return String(text).split('‖').map(s=>s.trim()).filter(Boolean).map(s=>{
const f=s.split('｜').map(x=>x.trim());
const v=parseFloat(f[3]);
return {name:f[0]||'?', ml:f[1]||'0', share:f[2]||'0', vit:isNaN(v)?null:v, acts:(f[4]&&f[4]!=='-')?f[4].split('；').map(x=>x.trim()).filter(Boolean):[], know:f[5]||''};
});
}
function parseEgg(text){
if(!hasValue(text)) return null;
const f=String(text).split('｜').map(x=>x.trim());
if(!f[0]) return null;
return {key:f[0], title:f[1]||'', detail:f[2]||'', n:parseInt(f[3])||1, sperm:f[4]==='1', phase:f[5]||'', side:f[6]==='R'?'R':'L'};
}
function parseFluid(text){
if(!hasValue(text)) return null;
const f=String(text).split('｜').map(x=>parseFloat(x));
if(!isFinite(f[0])||!(f[1]>0)||!isFinite(f[1])) return null;
return {ml:Math.max(0,f[0]), cap:f[1], rate:isFinite(f[2])&&f[2]>0?f[2]:0};
}
function parseCal(text){
if(!hasValue(text)) return null;
const f=String(text).split('｜').map(x=>x.trim());
const odds=String(f[4]||'').split(',').map(Number).filter(x=>!isNaN(x));
if(!odds.length) return null;
return {days:parseInt(f[0])||odds.length, today:parseInt(f[1])||0, ov:parseInt(f[2])||0, period:parseInt(f[3])||5, odds};
}

// ---------- 绘制 ----------
function spermLevel(v){
if(v===null) return ['#b3adc2','无精液'];
for(const [min,c,l] of SPERM_LEVELS) if(v>=min) return [c,l];
return ['#b3adc2','已失活'];
}
const SPERM_KNOW={Y:['k-y','知情','她知道这些精液进了体内'],N:['k-n','不知情','她本人不知道这些精液进了体内'],P:['k-p','部分不知情','其中有几次她本人不知道']};
function spermKnow(k){const t=SPERM_KNOW[k];return t?'<span class="sperm-know '+t[0]+'" title="'+t[2]+'">'+t[1]+'</span>':'';}
function renderSperm(list){
const boxes=list.map(x=>{
const [c,l]=spermLevel(x.vit);
const badge=x.vit===null?l:l+' '+Math.round(x.vit)+'%';
return '<div class="sperm-box" style="--dot:'+c+'"><div class="sperm-head"><span class="sperm-dot"></span><span class="sperm-name">'+safe(x.name)+'</span>'+spermKnow(x.know)+'<span class="sperm-vit">活性 '+safe(badge)+'</span></div>'
+'<div class="sperm-amt">体内 '+safe(x.ml)+'ml <small>· 占 '+safe(x.share)+'%</small></div>'
+(x.acts.length?'<div class="sperm-acts">'+x.acts.map(a=>safe(a).replace('〔不知情〕',spermKnow('N'))).join('<br>')+'</div>':'')
+'</div>';
}).join('');
const legend='<div class="sperm-legend">'+SPERM_LEVELS.map(([m,c,l])=>'<span style="--dot:'+c+'"><i></i>'+l+' ≥'+m+'%</span>').join('')+'<span style="--dot:#b3adc2"><i></i>已失活 / 无精液</span></div>';
return '<div class="sperm-list">'+boxes+'</div>'+legend;
}
const UTERUS_LINING={menses:1,follicular:1.4,fertile:2.2,ovulation:2.5,postov:2.8,luteal:3.4,premenstrual:3.4,late:3.4,pending:3.6,preg:4,post:1.6};
// 照用户给的参考图：心形的宫体（顶上两个圆鼓、中间微微凹下，两侧向下收成细颈），宫体只画腔体；两侧是输卵管和卵巢；
// 颈口那道横杠是子宫颈，精液在横杠之上的宫腔里；横杠下面接一小段通道（阴道），超过容积的液体越过子宫颈流到这里。
const UTERUS_BODY_OPEN='M53.3 68.3 C53.3 66 53.2 64.2 52.9 62.6 C51.8 59 49 55.6 45.4 51.2 C39 43.5 32.6 33.5 32.6 23.4 C32.6 15 38.8 9.2 46.4 9.2 C52.4 9.2 57.6 11.4 60 15.2 C62.4 11.4 67.6 9.2 73.6 9.2 C81.2 9.2 87.4 15 87.4 23.4 C87.4 33.5 81 43.5 74.6 51.2 C71 55.6 68.2 59 67.1 62.6 C66.8 64.2 66.7 66 66.7 68.3';
const UTERUS_BODY=UTERUS_BODY_OPEN+' Z';
const UTERUS_TUBE='M53.3 68.3 L66.7 68.3 C67.4 74 68.2 79 68.2 83 Q68.2 87 64.4 87 L55.6 87 Q51.8 87 51.8 83 C51.8 79 52.6 74 53.3 68.3 Z';
const UTERUS_OUTLINE=UTERUS_BODY_OPEN+' C67.4 74 68.2 79 68.2 83 Q68.2 87 64.4 87 L55.6 87 Q51.8 87 51.8 83 C51.8 79 52.6 74 53.3 68.3 Z';
const UTERUS_CERVIX='M53.7 68.3 H66.3';
// 两侧的输卵管和卵巢（照参考图的画风）：输卵管从宫体肩部向外上方拱起、绕下来，末端是伞端的两根小须，下面是椭圆形的卵巢，带两个小卵泡。
// 只写左侧，右侧水平翻转；优势卵泡期在排卵那一侧的卵巢里画一个大卵泡
const UTERUS_ADNEXA='<path d="M33.8 17.6 C29.5 9.6 19.5 7.4 14.2 12.8 C10.2 17 10.8 23.6 14.4 27.8 M14.4 27.8 L10.2 30.8 M14.4 27.8 L12 32.2" class="ln"/>'
+'<ellipse cx="19.6" cy="38" rx="6.4" ry="8.4" transform="rotate(-14 19.6 38)" class="ova"/>';
function uterusOvary(big){return UTERUS_ADNEXA+(big?'<circle cx="19.8" cy="37.6" r="3.6" class="fl"/><circle cx="17.4" cy="43.4" r="1.1" class="fol"/>':'<circle cx="18" cy="35.2" r="1.3" class="fol"/><circle cx="21.2" cy="40.8" r="1.1" class="fol"/>');}
// 液体占宫腔面积的比例 → 液面高度：把宫腔栅格化后从子宫颈往上累加面积得到
const UTERUS_FILL=[[0,68.3],[0.02,65],[0.05,60.3],[0.1,54.6],[0.15,50.5],[0.2,47.1],[0.3,41.4],[0.4,36.5],[0.5,32.1],[0.6,27.9],[0.7,23.8],[0.8,19.6],[0.9,15.3],[0.95,13],[0.98,11.2],[1,9.2]];
function uterusLevel(f){const T=UTERUS_FILL;for(let i=1;i<T.length;i++){const [f1,y1]=T[i],[f0,y0]=T[i-1];if(f<=f1) return y0+(y1-y0)*(f-f0)/(f1-f0);}return T[T.length-1][1];}
let UTERUS_SEQ=0;
function eggC(x,y,r,c){return '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" class="'+(c||'fl')+'"/>';}
function eggRing(x,y,cnt,rad,r,c){let o='';for(let i=0;i<cnt;i++){const a=i/cnt*Math.PI*2;o+=eggC((x+rad*Math.cos(a)).toFixed(1),(y+rad*Math.sin(a)).toFixed(1),r,c);}return o;}
function eggHeart(x,y){return '<path d="M'+x+' '+(y+1.6)+' c-1.4 -2.4 -5 -1.7 -4.4 1.2 c0.4 1.8 4.4 4.4 4.4 4.4 c0 0 4 -2.6 4.4 -4.4 c0.6 -2.9 -3 -3.6 -4.4 -1.2z" class="soft"/>';}
function uterusSvg(k,n,phase,side,fluid){
const C=eggC;
const lw=UTERUS_LINING[phase]||2;
// 通道 → 宫腔底色 → 宫内液体 → 内膜（只在宫腔内侧，厚度随周期变化）→ 外轮廓 → 子宫颈横杠 → 高光
const id='uterus-clip-'+(++UTERUS_SEQ), tid='uterus-tube-'+UTERUS_SEQ;
const bigL=k==='dominant'&&side!=='R', bigR=k==='dominant'&&side==='R';
let s='<clipPath id="'+id+'"><path d="'+UTERUS_BODY+'"/></clipPath>'
+uterusOvary(bigL)+'<g transform="translate(120 0) scale(-1 1)">'+uterusOvary(bigR)+'</g>'
+'<path d="'+UTERUS_TUBE+'" class="vag"/><path d="'+UTERUS_BODY+'" class="dome"/>';
// 宫内液体在子宫颈之上，液面高度按面积比例查表；超过容积时越过子宫颈，流进下面的通道（滴落 + 底部积一点）
if(fluid&&fluid.ml>0){
const y=uterusLevel(Math.min(1,fluid.ml/fluid.cap)).toFixed(1);
s+='<path clip-path="url(#'+id+')" d="M30 '+y+' q7.5 -1.6 15 0 t15 0 t15 0 t15 0 V70 H30 z" class="fluid"/>';
// 缓慢溢出：两滴液体从子宫颈下面接连滴落，速度跟脚本里“每小时流出多少”走（越快滴得越快）；没有速度（旧脚本或设为 0）时画成静止的两滴
if(fluid.ml>fluid.cap){
const dur=fluid.rate>0?Math.min(8,Math.max(1.2,48/fluid.rate)).toFixed(1):0;
s+='<clipPath id="'+tid+'"><path d="'+UTERUS_TUBE+'"/></clipPath><path clip-path="url(#'+tid+')" d="M50 83.6 q2.5 -1 5 0 t5 0 t5 0 t5 0 V88 H50 z" class="fluid"/>'
+'<g class="drip'+(dur?' on':'')+'"'+(dur?' style="--drip:'+dur+'s"':'')+'><path d="M60 70.6 q1.6 2.3 0 3.9 q-1.6 -1.6 0 -3.9z" class="fluid"/><path d="M58.4 76.4 q1.3 1.9 0 3.2 q-1.3 -1.3 0 -3.2z" class="fluid"/></g>';
}
}
s+='<path clip-path="url(#'+id+')" d="'+UTERUS_BODY_OPEN+'" class="lining" style="stroke-width:'+lw*2+'"/>'
+'<path d="'+UTERUS_OUTLINE+'" class="ln"/><path d="'+UTERUS_CERVIX+'" class="cx'+(phase==='preg'?' closed':'')+'"/>'
+'<path d="M48.5 23.4 Q60 19.2 71.5 23.4" class="hl"/>';
if(phase==='menses') s+='<path d="M56.6 71.6 q1.8 2.5 0 4.3 q-1.8 -1.8 0 -4.3z M63.2 77.4 q1.5 2.1 0 3.6 q-1.5 -1.5 0 -3.6z" class="blood"/>';
let m='', mid='';
switch(k){
// 排出的卵子、受精卵、2/4/8 细胞、退化的卵子都还在输卵管里，不画在子宫图中（看卵子状态小方框）
// 桑椹胚按左侧写，右侧排卵时水平翻转
case 'morula': m=C(45.5,21,4,'ln thin')+eggRing(45.5,21,7,2.3,1.15)+C(45.5,21,1.2); break;
case 'blastocyst': m=C(60,37,4.6)+C(60,37.7,3,'cav')+'<path d="M57.2 35.6 q2.8 -3 5.6 0 q-2.8 1.3 -5.6 0z" class="soft"/>'; break;
case 'lost': mid='<g class="faint">'+C(60,77.5,3.2,'ln dash')+'</g><path d="M60 88 v4 M58.2 90.2 l1.8 1.8 l1.8 -1.8" class="ln thin"/>'; break;
case 'implanted': mid=C(60,20,4.8)+'<path d="M57.1 19 q2.9 -3 5.8 0 q-2.9 1.4 -5.8 0z" class="soft"/>'+eggHeart(60,3.2); break;
case 'fetus': mid='<g transform="translate(0 -4)">'+C(60,39,10.5,'cav')+'<path d="M56 34.5 a3.6 3.6 0 1 1 5.5 3.2 c2.8 1.6 3.4 5.4 1 7.6 c-2.2 2 -5.6 1.4 -6.6 -1.2 c-0.8 -2.2 0.4 -4.4 2.6 -5" class="ln"/>'+C(57.6,35,.9,'soft')+'</g>'+eggHeart(60,3.2); break;
case 'shell': {const pos=[[51,38],[69,38],[60,26.5]];for(let i=0;i<Math.min(n,3);i++) mid+='<ellipse cx="'+pos[i][0]+'" cy="'+pos[i][1]+'" rx="4.2" ry="5.6" class="fl"/>'+C(pos[i][0]-1.2,pos[i][1]-1.5,.9,'soft')+C(pos[i][0]+1.3,pos[i][1]+1.6,.8,'soft');} break;
default: break;
}
if(m&&side==='R') m='<g transform="translate(120 0) scale(-1 1)">'+m+'</g>';
if(m||mid) s+='<g class="mk">'+m+mid+'</g>';
if(n>1) s+='<text x="112" y="90" text-anchor="end" class="num">×'+n+'</text>';
return '<svg viewBox="7 3 106 90" aria-hidden="true">'+s+'</svg>';
}
// 卵子状态小方框里的图标（照用户手绘示意图：圆形卵子 + 偏上的小核；精子画成“圆头 + 弯尾”从四周游向卵子）。卵泡发育中不画
// 每只精子：[方位角°, 头到卵心距离, 尾长, 尾巴摆幅, 偏离径向的角度°]——手工打散；精子比卵子小得多，头小、尾细，尾巴画成 S 形摆动
const EGG_SPERM=[[-150,28.5,12,2.4,12],[-116,31,10,-2,-20],[-58,29,13,2.6,24],[-17,32.5,9.5,-2.2,-14],[25,28.5,12.5,2,16],[79,30.5,11,-2.6,-22],[131,29,12,2.2,9],[175,32,10,-2,-26]];
function eggSperm(a,r0,len,wave,tilt){
const ar=a*Math.PI/180, dr=(a+tilt)*Math.PI/180, ux=Math.cos(dr), uy=Math.sin(dr), px=-uy, py=ux;
const hx=50+r0*Math.cos(ar), hy=50+r0*Math.sin(ar);
const f=v=>v.toFixed(1);
return '<path d="M'+f(hx)+' '+f(hy)+' Q'+f(hx+ux*len*.25+px*wave)+' '+f(hy+uy*len*.25+py*wave)+' '+f(hx+ux*len*.5)+' '+f(hy+uy*len*.5)+' T'+f(hx+ux*len)+' '+f(hy+uy*len)+'" class="ln tail"/>'
+'<ellipse cx="'+f(hx-ux*.6)+'" cy="'+f(hy-uy*.6)+'" rx="1.8" ry="1.2" transform="rotate('+f(a+tilt)+' '+f(hx-ux*.6)+' '+f(hy-uy*.6)+')" class="head"/>';
}
function eggSpermRing(){return EGG_SPERM.map(x=>eggSperm(...x)).join('');}
function eggIcon(k,sperm){
const C=eggC, ovum=C(50,50,24,'ovum'), nucleus=C(52,46.5,4.8,'ln sk'), ring=sperm?eggSpermRing():'';
const wall='<path d="M0 98 C30 94 55 88 68 74 S90 46 100 36" class="ln sk"/>';
let s='';
switch(k){
case 'dominant': s=C(50,50,40,'cav')+'<path d="M22 82 q28 -30 56 0" class="soft"/>'+C(50,62,13,'ovum')+C(51,59.5,3.4,'ln sk'); break;
case 'released': s=ring+ovum+nucleus; break;
case 'zygote': s=eggSpermRing()+ovum+nucleus+'<path d="M50 75.5 Q51.6 78.5 50 81.5 T50 87.5" class="ln tail"/><ellipse cx="50" cy="73.4" rx="1.3" ry="2" class="head"/>'; break;
case 'cell2': s=ring+ovum+C(43.5,50,7.2)+C(56.5,50,7.2); break;
case 'cell4': s=ring+ovum+C(44,44,6)+C(56,44,6)+C(44,56,6)+C(56,56,6); break;
case 'cell8': s=ring+ovum+eggRing(50,50,7,8.4,4.2)+C(50,50,4.2); break;
case 'morula': s=ovum+eggRing(50,50,9,10.5,3.8)+eggRing(50,50,4,4.2,3.6)+wall; break;
case 'blastocyst': s=ovum+C(50,53,16,'cav')+'<path d="M38 44 q12 -14 24 0 q-12 6 -24 0z" class="soft"/>'+wall; break;
case 'implanted': s=C(50,60,17,'ovum')+'<path d="M38 55 q12 -14 24 0 q-12 6 -24 0z" class="soft"/>'+'<path d="M0 70 q12.5 -8 25 0 t25 0 t25 0 t25 0 V100 H0Z" class="soft"/><path d="M0 70 q12.5 -8 25 0 t25 0 t25 0 t25 0" class="ln sk"/>'+'<path d="M50 26 c-2.4 -4 -8.6 -2.9 -7.5 2 c0.7 3.1 7.5 7.5 7.5 7.5 c0 0 6.8 -4.4 7.5 -7.5 c1.1 -4.9 -5.1 -6 -7.5 -2z" class="soft"/>'; break;
case 'degenerated': s='<g class="faint">'+C(50,50,24,'ovum dash')+nucleus+'</g>'; break;
case 'lost': s='<g class="faint">'+C(50,42,22,'ovum dash')+C(50,44,14,'cav')+'</g><path d="M50 70 v20 M43 83 l7 7 l7 -7" class="ln sk"/>'; break;
case 'fetus': s=C(50,50,38,'cav')+'<path d="M38 36 a12.5 12.5 0 1 1 19 11 c9.4 5.5 11.7 18.8 3.4 26.3 c-7.5 6.9 -19.4 4.7 -22.8 -4 c-2.8 -7.5 1.2 -15 8.8 -17.2" class="ln sk"/>'; break;
case 'shell': s='<path d="M50 9 C72 9 83 45 83 62 C83 81 69 92 50 92 C31 92 17 81 17 62 C17 45 28 9 50 9Z" class="ovum"/>'+C(39,44,4,'soft')+C(62,59,4.6,'soft')+C(45,73,3.4,'soft'); break;
case 'dormant': s='<path d="M69 16 a31 31 0 1 0 22 50 a23 23 0 1 1 -22 -50z" class="ovum"/>'; break;
default: return '';
}
return '<svg viewBox="0 0 100 100" aria-hidden="true">'+s+'</svg>';
}
function eggArt(e,fluid){
let cap='', tip=e.title;
if(fluid){
const pct=Math.round(fluid.ml/fluid.cap*100), over=fluid.ml>fluid.cap;
const pctTxt=pct<1?'<1%':pct>999?'999%+':pct+'%';
cap=fluid.ml>0?safe('宫内液体 '+pctTxt+(over?' 溢出':''))+'<br><span class="egg-cap-ml">'+safe(fluid.ml+' / '+fluid.cap+' ml')+'</span>':'宫内无液体';
tip=fluid.ml>0?'宫内液体 '+fluid.ml+'ml，宫腔容积 '+fluid.cap+'ml（'+pct+'%）'+(over&&fluid.rate>0?'，超出部分每小时流出约 '+fluid.rate+'%':''):'宫内无液体';
}
return '<div class="egg-art egg-ink" title="'+safe(tip)+'">'+uterusSvg(e.key,e.n,e.phase,e.side,fluid)+(cap?'<div class="egg-cap">'+cap+'</div>':'')+'</div>';
}
function eggBox(e){
return '<div class="egg-box egg-ink">'+eggIcon(e.key,e.sperm)+'<div><div class="egg-box-k">卵子状态</div><div class="egg-box-t">'+safe(e.title)+(e.n>1?' ×'+e.n:'')+'</div>'+(e.detail?'<div class="egg-box-d">'+safe(e.detail)+'</div>':'')+'</div></div>';
}
const CAL_LEVELS=[[25,'#e0446a','#ffffff','极高'],[15,'#ef7592','#ffffff','高'],[8,'#f6a6b8','#7a2944','中'],[2,'#fbd0da','#7a2944','低'],[0.1,'#fde9ee','#9a6b7c','很低']];
function calColor(p){for(const [min,bg,fg] of CAL_LEVELS) if(p>=min) return [bg,fg]; return null;}
function renderCal(c){
const cells=c.odds.map((p,i)=>{
const d=i+1, col=calColor(p);
const cls='cal-day'+(d===c.today?' today':'')+(d===c.ov?' ov':'')+(d<=c.period?' period':'')+(col?'':' zero');
const tip='周期第 '+d+' 天'+(d===c.ov?'（排卵日）':'')+(d<=c.period?'（经期）':'')+(d===c.today?'（今天）':'')+'：受孕率约 '+p+'%';
return '<div class="'+cls+'" title="'+safe(tip)+'"'+(col?' style="background:'+col[0]+';color:'+col[1]+'"':'')+'>'+(d===c.today?'<i class="cal-today-tag">今天</i>':'')+'<b>'+d+'</b>'+(p>=1?'<small>'+Math.round(p)+'%</small>':'')+'</div>';
}).join('');
const legend='<div class="cal-legend">'+CAL_LEVELS.map(([m,bg,fg,l])=>'<span><i style="background:'+bg+'"></i>'+l+(m>=1?' ≥'+m+'%':'')+'</span>').join('')
+'<span><i></i>≈0</span><span><b>✦</b> 排卵日</span><span><i class="pd"></i> 经期</span><span><i class="td"></i>今天</span></div>';
const now=c.odds[c.today-1];
return '<div class="cal-head">第 '+c.today+' 天 / 共 '+c.days+' 天 · 今天受孕率约 '+(now===undefined?0:now)+'%</div><div class="cal-grid">'+cells+'</div>'+legend;
}

export { safe, hasValue, parseSperm, parseEgg, parseFluid, parseCal, renderSperm, renderCal, uterusSvg, uterusLevel, eggIcon, eggArt, eggBox, UTERUS_FILL };
