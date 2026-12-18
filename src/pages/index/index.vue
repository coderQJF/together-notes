<script setup lang="ts">
import {ref,reactive,computed,onMounted,onUnmounted,nextTick,watch} from 'vue';
import {onLoad,onShow,onHide,onShareAppMessage,onShareTimeline} from '@dcloudio/uni-app';
import {appFriendShare,appTimelineShare,enableAppShareMenu} from '../../services/app-share';
import {createPageShareHandler} from '../../services/share-handler';
import BulkSelectionBar from '../../components/BulkSelectionBar.vue';
import BulkSelectionToolbar from '../../components/BulkSelectionToolbar.vue';
import SelectableCard from '../../components/SelectableCard.vue';
import {cancelPendingHolds} from '../../services/hold-gesture';
import JellyTabs from '../../components/JellyTabs.vue';
import LegalLinks from '../../components/LegalLinks.vue';
import StatusIcon from '../../components/StatusIcon.vue';
import GuestNotice from '../../components/GuestNotice.vue';
import WaterCupIcon from '../../components/WaterCupIcon.vue';
import ChatEntry from '../../features/ai-chat/ChatEntry.vue';
import {request,login,loginWithApp,registerWithApp,cachedHome,saveHomeSnapshot,guestItemCount,importGuestItems,type User,type Item,type Message} from '../../services/api';
import {formatDateTime,formatDayHeading} from '../../utils/date';
import {errorMessage} from '../../utils/errors';
import {openExternalUrl} from '../../utils/platform';
import {configureBackgroundReminderSync,syncLocalReminders,syncStockSystemNotifications} from '../../services/local-reminders';
import {syncHomeWidgetNotes} from '../../services/home-widget';
type AiScope='all'|'notes'|'sports'|'news';
type AiStrategy='smart'|'local'|'online';
type AiStatus={configured:boolean;model:string|null;localSearch?:boolean;webSearchEnabled?:boolean;webSearch?:boolean};
type AiCitation={id?:string;index?:number;sourceId?:string;type:string;title:string;subtitle?:string;route?:string;url?:string};
type AiSearchResult={answer:string;mode:'local'|'web'|'model'|'empty';citations:AiCitation[];model:string;generatedAt:string;fallbackCode?:string};
type AppAuthStatus={registrationEnabled:boolean};
type UiError={message:string;code?:string};
const user=ref<User|null>(null),items=ref<Item[]>([]),messages=ref<Message[]>([]),page=ref('notes'),ready=ref(false),error=ref(''),query=ref(''),scope=ref('all'),category=ref('待办'),agree=ref(false),keyboardOpen=ref(false),aiQuery=ref(''),aiScope=ref<AiScope>('all'),aiStrategy=ref<AiStrategy>('smart');
const authMode=ref<'login'|'register'>('login'),authUsername=ref(''),authPassword=ref(''),authNickname=ref(''),authBetaCode=ref(''),appAuthStatus=ref<AppAuthStatus|null>(null);
const authOpen=ref(false),localGuestCount=ref(0);
let authRoute=false;
function openLogin(){agree.value=false;authOpen.value=true;if(showAppAuth)void loadAppAuthStatus()}
function closeLogin(){authOpen.value=false;agree.value=false;if(authRoute&&getCurrentPages().length>1)uni.navigateBack()}
async function offerGuestImport(){
 localGuestCount.value=guestItemCount();if(!localGuestCount.value)return;
 const accepted=await new Promise<boolean>(resolve=>uni.showModal({title:'同步本机游客记录？',content:`有 ${localGuestCount.value} 条本机记录。是否同步到当前账号？保持仅自己可见；暂不同步会继续保留在本机。`,confirmText:'同步记录',cancelText:'暂不同步',success:r=>resolve(Boolean(r.confirm)),fail:()=>resolve(false)}));
 if(accepted){await importGuestItems();localGuestCount.value=guestItemCount()}
}
async function finishLogin(){await offerGuestImport();await refresh(true);closeLogin()}
async function importLocalRecords(){await act('guest-import',async()=>{await offerGuestImport();await refresh(true)})}
let showAppAuth=false;
// #ifdef APP-PLUS
showAppAuth=true;
// #endif
// #ifdef H5
showAppAuth=true;
// #endif
const aiStatus=ref<AiStatus|null>(null),aiStatusLoading=ref(false),aiStatusError=ref<UiError|null>(null),aiSearching=ref(false),aiSearchError=ref<UiError|null>(null),aiResult=ref<AiSearchResult|null>(null);
const pending=reactive<Record<string,boolean>>({});
const selectionMode=ref(false),selectedItemIds=ref<string[]>([]),bulkDeleting=ref(false);
const today=ref(formatDayHeading());
const tabs=[
 {key:'notes',name:'随记',icon:'/static/nav-icons/note-inactive.png',activeIcon:'/static/nav-icons/note-active.png'},
 {key:'reminders',name:'提醒',icon:'/static/nav-icons/bell-inactive.png',activeIcon:'/static/nav-icons/bell-active.png'},
 {key:'search',name:'搜搜',icon:'/static/nav-icons/search-inactive.png',activeIcon:'/static/nav-icons/search-active.png'}
];
const aiScopes:Array<{key:AiScope;name:string}>=[{key:'all',name:'全部'},{key:'notes',name:'小记'},{key:'sports',name:'比赛'},{key:'news',name:'新闻'}];
const aiStrategies:Array<{key:AiStrategy;name:string;hint:string}>=[{key:'smart',name:'智能',hint:'先找小记，找不到再问模型'},{key:'local',name:'只搜本地',hint:'只查看你有权限访问的内容'},{key:'online',name:'问模型',hint:'跳过本地，直接回答当前问题'}];
const noteScopeTabs=[{key:'all',label:'全部'},{key:'mine',label:'私人'},{key:'shared',label:'我们俩'}];
const reminderTabs=[{key:'待办',label:'待办'},{key:'比赛',label:'比赛'},{key:'新闻',label:'新闻'},{key:'消息',label:'消息'}];
const strategyTabs=aiStrategies.map(item=>({key:item.key,label:item.name}));
const authTabs=[{key:'login',label:'已有账号'},{key:'register',label:'新用户注册'}];
const quickPrompts=['明天是什么日子？','这周我们有哪些安排？','下一场关注的比赛是什么时候？'];
const list=computed(()=>items.value.filter(i=>i.kind===(page.value==='reminders'?'reminder':'note')&&(scope.value==='all'||i.scope===scope.value)&&(!query.value||(i.title+' '+i.content).includes(query.value))).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(b.updatedAt||'').localeCompare(a.updatedAt||'')));
const selectedIdSet=computed(()=>new Set(selectedItemIds.value));
const selectedCount=computed(()=>selectedItemIds.value.length);
const selectableItems=computed(()=>list.value.filter(canDeleteItem));
const allItemsSelected=computed(()=>Boolean(selectableItems.value.length)&&selectableItems.value.every(isItemSelected));
const unread=computed(()=>messages.value.filter(m=>!m.seen).length);
const aiCanSearch=computed(()=>Boolean(aiQuery.value.trim()&&!aiSearching.value));
const aiStrategyHint=computed(()=>aiStrategies.find(item=>item.key===aiStrategy.value)?.hint||'');
const aiWebSearchEnabled=computed(()=>Boolean(aiStatus.value?.configured&&(aiStatus.value?.webSearchEnabled??aiStatus.value?.webSearch)));
const aiOnlineIssue=computed(()=>aiResult.value?.mode==='empty'&&Boolean(aiResult.value.fallbackCode)&&!['AI_UNCONFIGURED','AI_WEB_SEARCH_DISABLED'].includes(aiResult.value.fallbackCode||''));
let timer:ReturnType<typeof setInterval>|undefined,refreshing:Promise<void>|undefined,mutationEpoch=0,refreshSequence=0,selectionSession='';
function showInlineError(e:unknown){error.value=errorMessage(e,'暂时无法加载，请稍后重试')}
function showActionError(e:unknown){uni.showToast({title:errorMessage(e,'操作没有完成，请稍后重试'),icon:'none'})}
function toUiError(e:unknown,fallback='请求失败'):UiError{const value=e as {code?:string};return{message:errorMessage(e,fallback),code:value?.code}}
async function act(key:string,fn:()=>Promise<void>){if(pending[key])return;pending[key]=true;error.value='';try{await fn()}catch(e){showActionError(e)}finally{pending[key]=false}}
async function performRefresh(epoch=mutationEpoch){const session=String(uni.getStorageSync('session')||'');localGuestCount.value=guestItemCount();if(!session){restoreHomeSnapshot();reconcileSelection(items.value);configureBackgroundReminderSync();error.value='';return}try{const [u,i,m]=await Promise.all([request<User>('/me'),request<Item[]>('/items'),request<Message[]>('/notifications')]);if(epoch!==mutationEpoch||session!==String(uni.getStorageSync('session')||''))return;user.value=u;items.value=i;messages.value=m;reconcileSelection(i);saveHomeSnapshot(session,{user:u,items:i,messages:m});error.value='';syncLocalReminders(i,u);syncStockSystemNotifications(i,m);configureBackgroundReminderSync();syncHomeWidgetNotes(i)}catch(e){if(epoch!==mutationEpoch)return;if(!uni.getStorageSync('session')){restoreHomeSnapshot();configureBackgroundReminderSync();error.value='';return}throw e}}
function refresh(force=false){if(refreshing&&!force)return refreshing;const epoch=mutationEpoch,sequence=++refreshSequence;const tracked=performRefresh(epoch).finally(()=>{if(refreshSequence===sequence)refreshing=undefined});refreshing=tracked;return tracked}
function restoreHomeSnapshot(){const session=String(uni.getStorageSync('session')||''),snapshot=cachedHome();if(!snapshot)return false;user.value=snapshot.user;items.value=snapshot.items;messages.value=snapshot.messages;ready.value=true;syncLocalReminders(items.value,user.value);if(user.value.guest)void syncHomeWidgetNotes(items.value);configureBackgroundReminderSync();return true}
async function signIn(){await act('login',async()=>{if(!agree.value)throw new Error('请先确认数据使用说明');user.value=await login();await finishLogin()})}
async function loadAppAuthStatus(){try{appAuthStatus.value=await request<AppAuthStatus>('/auth/app/status')}catch{appAuthStatus.value={registrationEnabled:false}}}
async function submitAppAuth(){await act('login',async()=>{if(!agree.value)throw new Error('请先阅读并同意用户协议与隐私政策');const username=authUsername.value.trim(),password=authPassword.value;if(!username||!password)throw new Error('请填写账号和密码');if(authMode.value==='register'){if(!appAuthStatus.value?.registrationEnabled)throw new Error('App 内测注册尚未开放');if(!authNickname.value.trim())throw new Error('请填写昵称');if(!authBetaCode.value.trim())throw new Error('请填写内测口令')}user.value=authMode.value==='register'?await registerWithApp(username,password,authNickname.value.trim(),authBetaCode.value.trim()):await loginWithApp(username,password);authPassword.value='';authBetaCode.value='';await finishLogin()})}
function openLegal(document:'terms'|'privacy'){uni.navigateTo({url:`/pages/legal/legal?document=${document}`})}
function switchPage(key:string){exitSelectionMode();page.value=key;scope.value='all';query.value='';error.value='';keyboardOpen.value=false;uni.hideKeyboard();if(key==='search')void loadAiStatus()}
function choosePrompt(value:string){aiQuery.value=value;aiResult.value=null;aiSearchError.value=null}
function resetAiResult(){if(aiSearching.value)return;aiResult.value=null;aiSearchError.value=null}
function selectAiScope(value:AiScope){aiScope.value=value;aiResult.value=null;aiSearchError.value=null}
function selectAiStrategy(value:AiStrategy){if(aiSearching.value)return;if(value==='online'&&user.value?.guest){openLogin();return}aiStrategy.value=value;aiResult.value=null;aiSearchError.value=null}
function selectNoteScope(value:string){if(value==='shared'&&user.value?.guest){openLogin();return}scope.value=value}
function continueWithModel(){if(user.value?.guest){openLogin();return}aiStrategy.value='online';aiResult.value=null;aiSearchError.value=null;void searchWithAi()}
async function loadAiStatus(){if(!user.value||aiStatusLoading.value)return;aiStatusLoading.value=true;aiStatusError.value=null;try{aiStatus.value=await request<AiStatus>('/ai/status')}catch(e){aiStatus.value=null;aiStatusError.value=toUiError(e,'无法检查模型服务')}finally{aiStatusLoading.value=false}}
async function searchWithAi(){const value=aiQuery.value.trim();if(!value||aiSearching.value)return;keyboardOpen.value=false;uni.hideKeyboard();aiSearching.value=true;aiSearchError.value=null;aiResult.value=null;try{aiResult.value=await request<AiSearchResult>('/ai/search','POST',{query:value,scope:aiScope.value,strategy:aiStrategy.value},{timeout:65000});aiSearching.value=false;await nextTick();if(page.value==='search')uni.pageScrollTo({selector:aiResult.value?.mode==='empty'?'.search-empty':'.answer-result',duration:240})}catch(e){aiSearchError.value=toUiError(e,'暂时无法搜索，请稍后重试')}finally{aiSearching.value=false}}
function citationType(type:string){return({note:'小记',reminder:'提醒',sports:'比赛',match:'比赛',news:'新闻',web:'网页'} as Record<string,string>)[type]||'来源'}
function citationSubtitle(citation:AiCitation){if(!citation.subtitle)return citationType(citation.type);return Number.isFinite(Date.parse(citation.subtitle))?format(citation.subtitle):citation.subtitle}
function openCitation(citation:AiCitation){if(citation.route&&/^\/pages\/[\w/-]+(?:\?[^\s]*)?$/.test(citation.route)){uni.navigateTo({url:citation.route});return}if(!citation.url||!/^https?:\/\//i.test(citation.url)){uni.showToast({title:'该来源暂时无法打开',icon:'none'});return}openExternalUrl(citation.url)}
function edit(){uni.navigateTo({url:`/pages/editor/editor?kind=${page.value==='reminders'?'reminder':'note'}`})}
function detail(item:Item){if(!item.id)return;uni.navigateTo({url:`/pages/detail/detail?id=${encodeURIComponent(item.id)}`})}
function canDeleteItem(item:Item){return Boolean(item.id&&user.value?.id&&item.owner===user.value.id)}
function isItemSelected(item:Item){return Boolean(item.id&&selectedIdSet.value.has(item.id))}
function lockedItemLabel(item:Item){return item.owner?'对方创建':'不可删除'}
function exitSelectionMode(){cancelPendingHolds();selectionMode.value=false;selectedItemIds.value=[];selectionSession=''}
function toggleAllItems(){if(bulkDeleting.value)return;selectedItemIds.value=allItemsSelected.value?[]:selectableItems.value.map(item=>item.id!)}
watch(()=>user.value?.id,(next,previous)=>{if(previous&&next!==previous)exitSelectionMode()});
function reconcileSelection(nextItems:Item[]){
 if(!selectionMode.value)return;
 if(selectionSession!==String(uni.getStorageSync('session')||'')){exitSelectionMode();return}
 const selectableIds=new Set(nextItems.filter(canDeleteItem).map(item=>item.id!));
 selectedItemIds.value=selectedItemIds.value.filter(id=>selectableIds.has(id));
}
function explainLockedItem(item:Item){uni.showToast({title:item.owner&&user.value?.partner?'这条内容由对方创建，仅创建者可删除':'无法确认内容创建者，请刷新后重试',icon:'none'})}
function toggleItemSelection(item:Item){
 if(bulkDeleting.value)return;
 if(!canDeleteItem(item)){explainLockedItem(item);return}
 const id=item.id!;
 selectedItemIds.value=selectedIdSet.value.has(id)?selectedItemIds.value.filter(value=>value!==id):[...selectedItemIds.value,id];
}
function startItemSelection(item:Item){
 if(bulkDeleting.value||selectionMode.value)return;
 selectionSession=String(uni.getStorageSync('session')||'');
 selectionMode.value=true;keyboardOpen.value=false;uni.hideKeyboard();
 if(canDeleteItem(item)&&item.id&&!selectedIdSet.value.has(item.id))selectedItemIds.value=[...selectedItemIds.value,item.id];
 else if(!canDeleteItem(item))explainLockedItem(item);
}
function handleCardClick(item:Item){
 if(selectionMode.value){toggleItemSelection(item);return}
 detail(item);
}
function showDeleteConfirmation(count:number){return new Promise<boolean>(resolve=>uni.showModal({title:`删除选中的 ${count} 条内容？`,content:'删除后无法恢复。只会删除由你创建的内容。',confirmText:'删除',confirmColor:'#ae4b3b',success:result=>resolve(Boolean(result.confirm)),fail:()=>resolve(false)}))}
function syncDeletedItemsLocally(deletedIds:string[]){
 if(!deletedIds.length)return;
 const deleted=new Set(deletedIds);items.value=items.value.filter(item=>!item.id||!deleted.has(item.id));messages.value=messages.value.filter(message=>!message.itemId||!deleted.has(message.itemId));
 const session=String(uni.getStorageSync('session')||'');
 if(session&&user.value)saveHomeSnapshot(session,{user:user.value,items:items.value,messages:messages.value});
 if(user.value)syncLocalReminders(items.value,user.value);
 void syncHomeWidgetNotes(items.value);
}
async function deleteSelectedItems(){
 if(bulkDeleting.value||!selectedItemIds.value.length||!user.value)return;
 const targets=items.value.filter(item=>item.id&&selectedIdSet.value.has(item.id)&&canDeleteItem(item));
 if(!targets.length){uni.showToast({title:'没有可删除的内容',icon:'none'});return}
 if(!await showDeleteConfirmation(targets.length))return;
 bulkDeleting.value=true;
 const deletedIds:string[]=[],failedIds:string[]=[];let firstFailure='';
 try{
 for(const item of targets){
   try{await request(`/items/${encodeURIComponent(item.id!)}`,'DELETE');mutationEpoch+=1;deletedIds.push(item.id!)}
   catch(e){failedIds.push(item.id!);if(!firstFailure)firstFailure=errorMessage(e,'删除失败')}
  }
  syncDeletedItemsLocally(deletedIds);
  if(deletedIds.length)void refresh(true).catch(showInlineError);
  if(failedIds.length){
   selectedItemIds.value=failedIds;
   uni.showModal({title:deletedIds.length?'部分内容未删除':'删除失败',content:deletedIds.length?`已删除 ${deletedIds.length} 条，${failedIds.length} 条未删除。${firstFailure}`:firstFailure,showCancel:false,confirmText:'知道了',confirmColor:'#494032'});
  }else{exitSelectionMode();uni.showToast({title:`已删除 ${deletedIds.length} 条`,icon:'success'})}
 }finally{bulkDeleting.value=false}
}
function selectReminderCategory(value:string){if(value==='待办'){category.value=value;return}if(user.value?.guest){openLogin();return}if(value==='消息'){inbox();return}uni.navigateTo({url:value==='比赛'?'/pages/sports/sports':'/pages/news/news'})}
async function toggle(i:Item){await act('toggle:'+i.id,async()=>{await request('/items/'+i.id,'PUT',{...i,done:!i.done});restoreHomeSnapshot();void refresh(true).catch(showInlineError)})}
function openUs(){uni.navigateTo({url:'/pages/us/us'})}
function openWater(){uni.navigateTo({url:'/pages/water/water'})}
function openChat(){uni.navigateTo({url:'/pages/ai-chat/ai-chat'})}
function format(v?:string){return formatDateTime(v)}
function inbox(){uni.navigateTo({url:'/pages/inbox/inbox'})}
function start(){clearInterval(timer);timer=setInterval(()=>{if(user.value&&!selectionMode.value)refresh().catch(()=>{})},30000)}
// #ifdef MP-WEIXIN
onShareAppMessage(createPageShareHandler(appFriendShare));
onShareTimeline(createPageShareHandler(appTimelineShare));
// #endif
onShow(()=>enableAppShareMenu(true));
 onLoad(async(options)=>{restoreHomeSnapshot();authRoute=options?.login==='1';if(authRoute)openLogin();try{
 await refresh()}catch(e){showInlineError(e)}finally{ready.value=true}});onShow(()=>{today.value=formatDayHeading();restoreHomeSnapshot();start();if(ready.value)refresh().then(()=>{if(page.value==='search')void loadAiStatus()}).catch(showInlineError)});onHide(()=>{clearInterval(timer);cancelPendingHolds()});onUnmounted(()=>{clearInterval(timer);cancelPendingHolds()});
// System panels can interrupt a finger without completing the touch. Only transient
// press feedback is cancelled; selected items remain until an explicit action.
// #ifdef H5 || APP-PLUS
function cancelHiddenPress(){if(document.visibilityState==='hidden')cancelPendingHolds()}
onMounted(()=>{if(typeof window!=='undefined')window.addEventListener('blur',cancelPendingHolds);if(typeof document!=='undefined')document.addEventListener('visibilitychange',cancelHiddenPress)});
onUnmounted(()=>{if(typeof window!=='undefined')window.removeEventListener('blur',cancelPendingHolds);if(typeof document!=='undefined')document.removeEventListener('visibilitychange',cancelHiddenPress)});
// #endif
</script>
<template>
<view class="shell" :class="{ 'feed-shell': Boolean(user) && !authOpen && ['notes','reminders'].includes(page) }">
 <view class="header"><BulkSelectionBar v-if="selectionMode" class="header-selection" :selected-count="selectedCount" :deleting="bulkDeleting" @cancel="exitSelectionMode"/><view v-else class="brand-lockup"><button v-if="user" class="profile-trigger" hover-class="profile-pressed" :aria-label="user.partner?`进入我们的小空间，已与${user.partner.nickname}绑定`:'进入我们的小空间'" @click="openUs"><text class="profile-face">{{user.nickname.slice(0,1)}}</text></button><view class="wordmark"><text class="brand">小记</text><text class="brand-sub">TOGETHER</text></view></view>
  <!-- #ifndef MP-WEIXIN -->
  <ChatEntry v-if="!selectionMode && user && !authOpen && page==='notes'" @open="openChat" />
  <!-- #endif -->
 </view>
 <view v-if="!ready" class="empty">正在打开小记…</view>
  <view v-else-if="authOpen" class="login">
   <button class="guest-back" :disabled="pending.login" @click="closeLogin">{{user?.guest?'暂不登录，继续本地使用':'返回小记'}}</button>
   <view class="login-card">
    <!-- #ifdef MP-WEIXIN -->
    <text class="section-title">微信登录</text><text class="muted block">首次登录将自动创建账号</text><button class="primary" :disabled="pending.login" @click="signIn"><view v-if="pending.login" class="button-spinner"/><text>{{pending.login?'登录中…':'微信登录'}}</text></button>
    <!-- #endif -->
    <!-- #ifndef MP-WEIXIN -->
    <template v-if="showAppAuth">
      <text class="section-title">{{authMode==='login'?'登录小记':'注册新账号'}}</text>
      <JellyTabs v-model="authMode" class="auth-tabs" compact :options="authTabs" aria-label="选择登录或注册" />
      <view v-if="authMode==='login'" class="existing-account-note"><text>以前用过微信小程序？</text><text>你已经有账号，不要重新注册。先到小程序“小空间 → 在 Android App 登录”设置账号和密码，再回这里登录。</text></view>
      <text v-else class="auth-note register-warning">只有从未使用过小记时才注册；注册不会合并原来的小程序数据。</text>
      <view class="auth-form">
        <text class="auth-label">账号</text><input v-model="authUsername" maxlength="32" placeholder="4—32 位字母、数字或符号" confirm-type="next" @focus="keyboardOpen=true" @blur="keyboardOpen=false" />
        <template v-if="authMode==='register'"><text class="auth-label">昵称</text><input v-model="authNickname" maxlength="20" placeholder="在小记中显示的名字" confirm-type="next" @focus="keyboardOpen=true" @blur="keyboardOpen=false" /><text class="auth-label">内测口令</text><input v-model="authBetaCode" maxlength="128" placeholder="向内测组织者获取" confirm-type="next" @focus="keyboardOpen=true" @blur="keyboardOpen=false" /><text v-if="appAuthStatus&&!appAuthStatus.registrationEnabled" class="auth-note">当前服务器尚未开放 App 注册，已有账号仍可登录。</text></template>
        <text class="auth-label">密码</text><input v-model="authPassword" password maxlength="128" placeholder="至少 8 个字符" confirm-type="done" @focus="keyboardOpen=true" @blur="keyboardOpen=false" @confirm="submitAppAuth" />
      </view>
      <button class="primary" :disabled="pending.login||(authMode==='register'&&!appAuthStatus?.registrationEnabled)" @click="submitAppAuth"><view v-if="pending.login" class="button-spinner"/><text>{{pending.login?'请稍候…':authMode==='register'?'注册并进入':'登录'}}</text></button>
    </template>
    <!-- #endif -->
    <!-- #ifdef H5 --><template v-if="!showAppAuth"><text class="section-title">登录小记</text><view class="platform-tip">请在微信小程序或 App 中打开并登录</view></template><!-- #endif -->
    <view class="consent" @click="agree=!agree"><text class="check" :class="{checked:agree}"/><text>我已阅读并同意用户协议和隐私政策；私人备忘仅自己可见，选择共享后另一半可查看和编辑。</text></view>
    <LegalLinks class="login-legal-links" @open="openLegal" />
   </view>
  </view>
 <template v-else-if="user">
  <GuestNotice v-if="user.guest" login @login="openLogin" />
  <view v-else-if="localGuestCount" class="guest-import"><text>本机还有 {{localGuestCount}} 条游客记录，尚未同步。</text><button :disabled="pending['guest-import']" @click="importLocalRecords">同步到当前账号</button></view>
  <view v-if="['notes','reminders'].includes(page)" class="feed-page">
   <view class="feed-controls" :class="{'selection-controls-muted':selectionMode}">
    <view class="eyebrow">{{today}}<text>{{user.partner?'我们的双人空间':'我的小空间'}}</text></view>
    <view class="feed-heading"><view class="feed-heading-copy"><text class="headline">{{page==='notes'?'随手记下。':'别忘了这些小事。'}}</text><text class="muted block">{{page==='notes'?'你的想法，我们的日常。':'待办有安排，生活有期待。'}}</text></view><button v-if="!selectionMode && page==='notes'" class="water-entry" aria-label="饮水记录" @click="openWater"><WaterCupIcon /></button></view>
    <view class="feed-search">
     <input class="search" v-model="query" :disabled="selectionMode" placeholder="搜索标题或内容" @focus="keyboardOpen=true" @blur="keyboardOpen=false"/>
     <!-- #ifdef MP-WEIXIN -->
     <ChatEntry v-if="!selectionMode && page==='notes'" @open="openChat"/>
     <!-- #endif -->
    </view>
    <JellyTabs v-if="page==='notes'" :model-value="scope" class="page-tabs" :options="noteScopeTabs" aria-label="筛选小记" @change="selectNoteScope" />
    <JellyTabs v-else class="page-tabs" :model-value="category" :options="reminderTabs" aria-label="提醒分类" @change="selectReminderCategory" />
   </view>
  <scroll-view class="feed-scroll scrollbar-hidden" scroll-y enhanced :show-scrollbar="false" @scroll="cancelPendingHolds">
   <view class="feed-list">
    <view v-if="!list.length" class="empty"><text class="section-title">{{query?'没有找到相关内容':'从第一件小事开始'}}</text><text class="muted block">{{query?'换个关键词试试。':'点击右下角，记下你想记住的。'}}</text></view>
     <SelectableCard
      v-for="i in list"
      :key="i.id"
      :butter="Boolean(i.pinned)"
      :completed="Boolean(i.done)"
      :selecting="selectionMode"
      :selected="isItemSelected(i)"
      :locked="!canDeleteItem(i)"
      :disabled="bulkDeleting"
      :selection-label="canDeleteItem(i)?(isItemSelected(i)?'取消选择':'选择这条内容'):(i.owner?'对方创建，仅创建者可删除':'无法确认创建者，暂不可删除')"
      @hold="startItemSelection(i)"
      @activate="handleCardClick(i)"
      @toggle="toggleItemSelection(i)"
     >
      <template #meta><view class="card-meta"><view class="meta-tags"><text class="meta-tag">{{i.scope==='shared'?'我们俩':'仅自己'}}</text><text v-if="i.pinned" class="meta-tag pin-tag">置顶</text><text v-if="selectionMode&&!canDeleteItem(i)" class="meta-tag locked-tag">{{lockedItemLabel(i)}}</text></view><text class="card-time">{{i.kind==='reminder'?format(i.nextAt):format(i.updatedAt)}}</text></view></template>
      <view class="row"><text class="card-title" :class="{'completed-title':i.done}">{{i.title}}</text></view>
      <text v-if="i.content" class="excerpt">{{i.content}}</text><text class="muted small block">{{i.kind==='note'?(i.links.length?'附 '+i.links.length+' 个链接':'文字备忘'):(i.done?'已完成':({none:'单次',daily:'每天',weekly:'每周'} as any)[i.repeat||'none'])}}<!-- #ifdef APP-PLUS --> · 本机系统提醒<!-- #endif --><!-- #ifndef APP-PLUS --> · 站内提醒<!-- #endif --></text>
      <template #action><button v-if="i.kind==='reminder'" class="done" :disabled="pending['toggle:'+i.id]" :aria-label="i.done?'标记为待办':'标记为完成'" @touchstart.stop @click.stop="toggle(i)"><view v-if="pending['toggle:'+i.id]" class="button-spinner status-spinner"/><StatusIcon :checked="Boolean(i.done)" /></button></template>
     </SelectableCard>
   </view>
  </scroll-view>
 </view>
 <view v-else-if="page==='search'" class="ask-page">
  <view class="ask-kicker"><view class="preview-dot ready"/><text>{{aiWebSearchEnabled?'本地搜索 · 联网已配置':'本地搜索'}}</text><view style="margin-left:auto"><ChatEntry @open="openChat"/></view></view>
  <text class="headline ask-headline">搜搜我们的小记。</text><text class="muted block ask-subtitle">{{user?.guest?'搜索当前设备保存的小记和待办，无需登录，也不会上传内容。':'先找你有权限查看的内容，线索不足时再联网搜索，并标注真实来源。'}}</text>
  <JellyTabs class="strategy-control" compact :model-value="aiStrategy" :options="strategyTabs" :disabled="aiSearching" aria-label="选择搜索方式" @change="selectAiStrategy($event as AiStrategy)" /><text class="strategy-hint">{{aiStrategyHint}}</text>
  <view class="ask-composer" :class="{focused:keyboardOpen}"><textarea v-model="aiQuery" :disabled="aiSearching" auto-height maxlength="300" placeholder="比如：明天是什么日子？" @input="resetAiResult" @focus="keyboardOpen=true" @blur="keyboardOpen=false"/><view class="composer-footer"><text>{{aiQuery.length}} / 300</text><button :disabled="!aiCanSearch" :aria-label="aiSearching?'正在搜索':'发送问题'" @click="searchWithAi"><view v-if="aiSearching" class="button-spinner search-spinner"/><view v-else class="send-arrow"/></button></view></view>
  <scroll-view v-if="aiStrategy!=='online'" class="scope-scroll scrollbar-hidden" scroll-x :show-scrollbar="false"><view class="scope-row"><button v-for="item in aiScopes" :key="item.key" :disabled="aiSearching" :class="{active:aiScope===item.key}" :aria-pressed="aiScope===item.key" @click="selectAiScope(item.key)">{{item.name}}</button></view></scroll-view>
  <view class="privacy-note"><view class="lock-icon"><view class="lock-keyhole"/></view><text>{{user?.guest?'只在当前设备检索，不发送问题或内容到服务器。':aiStrategy==='online'?'直接询问模型，只发送当前问题，不附带你的小记。':aiStrategy==='local'?'只检索本地内容，不会调用模型。':'本地内容由服务器直接检索；没有结果时，只把当前问题发送给模型。'}}</text></view>
  <view v-if="aiSearching" class="search-state" aria-live="polite"><view class="search-pulse"><view/><view/><view/></view><text class="section-title">正在查找真实信息</text><text class="muted small block">先检查小记与提醒，需要时再联网搜索，可能要等几十秒。</text></view>
  <view v-else-if="aiSearchError" class="search-state search-error" aria-live="polite"><text class="section-title">这次没有搜到</text><text class="muted block">{{aiSearchError.message}}</text><text v-if="aiSearchError.code" class="ai-error-code">错误码：{{aiSearchError.code}}</text><button class="retry-search" :disabled="!aiCanSearch" @click="searchWithAi">重新搜索</button></view>
  <view v-else-if="aiResult?.mode==='empty'" class="search-state search-empty" aria-live="polite"><text class="section-title">没有找到相关数据</text><text class="muted block">本地内容没有匹配，联网补充暂时也没有可用结果。换个关键词试试。</text></view>
  <view v-else-if="aiResult" class="answer-result" :class="{'model-answer':aiResult.mode==='model','result-list-only':aiResult.citations.length}" aria-live="polite">
    <template v-if="aiResult.citations.length">
      <view class="result-heading"><view><text class="section-title">相关内容</text><text class="result-source">{{aiResult.mode==='web'?'来自公开网页':'来自本地内容'}}</text></view><text class="muted small">{{aiResult.citations.length}} 条</text></view>
      <view class="citation-list">
        <button v-for="(citation,index) in aiResult.citations" :key="citation.id||citation.sourceId||citation.url||`${citation.type}-${index}`" class="citation-card" :aria-label="`${citation.title}，打开${citationType(citation.type)}来源`" @click="openCitation(citation)"><text class="citation-kind">{{citationType(citation.type)}}</text><text class="citation-title">{{citation.title}}</text><text class="citation-subtitle">{{citationSubtitle(citation)}}</text><view class="citation-arrow"/></button>
      </view>
      <button v-if="aiResult.mode==='local'&&aiStrategy==='smart'" class="continue-model" @click="continueWithModel">改成问模型</button>
    </template>
    <template v-else>
      <view class="answer-meta"><text class="answer-mode">{{aiResult.mode==='model'?'模型回答':'搜索结果'}}</text><text>{{format(aiResult.generatedAt)}}</text></view>
      <text class="answer-copy">{{aiResult.answer}}</text>
      <view v-if="aiResult.mode==='model'" class="answer-disclaimer">未获取到网页来源，内容由模型直接回答，可能不完整或过时。</view>
      <view class="answer-footer"><text>{{aiResult.model}}</text><text>{{aiResult.mode==='model'?'未联网核验':'搜索结果'}}</text></view>
    </template>
  </view>
  <template v-else><view class="section-row"><text class="section-title">可以这样问</text><text class="muted small">点一下填入</text></view><button v-for="(prompt,index) in quickPrompts" :key="prompt" class="prompt-card" @click="choosePrompt(prompt)"><text class="prompt-index">0{{index+1}}</text><text>{{prompt}}</text><view class="prompt-arrow"/></button></template>
  <view class="model-card" :class="{unavailable:aiStatusError||aiOnlineIssue}"><view class="model-top"><view><text class="model-label">搜索能力</text><text class="section-title">{{aiStatusLoading?'正在检查联网配置':aiWebSearchEnabled?`本地搜索 + ${aiStatus?.model||'联网模型'}`:'本地搜索可用'}}</text></view><text class="model-status">{{aiStatusLoading?'检查中':aiOnlineIssue?'联网异常':aiWebSearchEnabled?'联网已配置':'仅本地'}}</text></view><view class="model-points"><text>本地搜索始终可用，不依赖模型连接</text><text>{{aiOnlineIssue?'最近一次联网没有成功，本地搜索不受影响':aiWebSearchEnabled?'本地没有结果时仅发送当前问题联网':'联网不可用时显示没有相关数据'}}</text><text>私人小记不会作为联网搜索内容发送</text></view><text v-if="aiStatusError" class="status-error">联网配置状态暂时无法检查，本地搜索不受影响。</text><button v-if="aiStatusError" class="model-action" @click="loadAiStatus">重新检查联网<view class="chevron-icon"/></button></view>
 </view>
 <BulkSelectionToolbar v-if="selectionMode" :selected-count="selectedCount" :selectable-count="selectableItems.length" :all-selected="allItemsSelected" :deleting="bulkDeleting" @delete="deleteSelectedItems" @select-all="toggleAllItems"/>
 <view v-else-if="['notes','reminders','search'].includes(page)&&!keyboardOpen" class="floating"><view class="dock"><button v-for="t in tabs" :key="t.key" :aria-label="t.name+(t.key==='reminders'&&unread?'，'+unread+' 条未读':'')" :aria-current="page===t.key?'page':undefined" :class="{selected:page===t.key}" @click="switchPage(t.key)"><view class="tab-icon-wrap"><image class="nav-icon" :src="page===t.key?t.activeIcon:t.icon" mode="aspectFit"/><text v-if="t.key==='reminders'&&unread" class="nav-badge">{{unread>99?'99+':unread}}</text></view><text class="nav-label">{{t.name}}</text></button></view><button class="add" aria-label="新建" @click="edit()"><view class="plus-icon"/></button></view>
 </template><text v-if="error" class="error">{{error}}</text>
</view>
</template>
<style scoped>
.feed-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.feed-heading-copy{flex:1;min-width:0}.water-entry{display:flex;align-items:center;justify-content:center;flex:0 0 60px;width:60px;height:64px;min-height:64px;margin:0;padding:0;border:0;background:transparent;border-radius:16px}.water-entry::after{border:0}
.guest-back{min-height:44px;margin:0;padding:8px 0;background:transparent;color:#494032;text-align:left}.guest-import{padding:12px 14px;border:1px solid #ece5d6;border-radius:16px;background:#fff;font-size:12px;line-height:1.7}.guest-import button{display:flex;align-items:center;justify-content:center;min-height:44px;margin:8px 0 0;background:#f7e7ad;color:#494032}
.shell{max-width:640px;margin:auto;padding:calc(22px + env(safe-area-inset-top)) 24px calc(120px + env(safe-area-inset-bottom));min-height:100vh}.header,.row,.eyebrow,.actions,.setting,.card-meta{display:flex;align-items:center;justify-content:space-between;gap:12px}.header{margin-bottom:30px}.brand-lockup,.wordmark{display:flex;align-items:center;min-width:0}.brand-lockup{gap:7px}.wordmark{white-space:nowrap}.brand{display:block;font-size:20px;font-weight:600}.brand-sub{display:block;font-size:10px;letter-spacing:2px;color:#988971;margin-left:8px}.profile-trigger{display:flex;align-items:center;justify-content:center;width:44px;min-width:44px;height:44px;min-height:44px;margin:0;padding:0;border:0;border-radius:50%;background:transparent;line-height:1}.profile-trigger::after{border:0}.profile-face{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border:1px solid #efd98d;border-radius:50%;background:#f7e7ad;color:#494032;font-size:15px;font-weight:600;line-height:1;transition:transform .16s ease,background .16s ease,color .16s ease}.profile-trigger.current .profile-face{border-color:#494032;background:#494032;color:#fff9e9}.profile-pressed .profile-face{transform:scale(.94)}.headline{display:block;font-size:30px;line-height:1.5;font-weight:600;letter-spacing:-.7px;margin:14px 0 8px}.block{display:block;margin:10px 0;line-height:1.7}.muted{color:#867b68}.small{font-size:12px}.eyebrow{font-size:12px;color:#867b68}.search,.form input,.form textarea,.picker{background:#fff;border:1px solid #ece5d6;border-radius:14px;padding:14px;width:100%;height:auto;color:#3e382d}.search{margin:25px 0 15px}.card-meta{font-size:11px;color:#867b68;margin-bottom:11px}.meta-tags{display:flex;align-items:center;gap:6px;min-width:0}.meta-tag{display:inline-flex;align-items:center;height:24px;padding:0 8px;border:1px solid #e9e1d3;border-radius:8px;background:rgba(255,255,255,.72);color:#6f6555;line-height:1;white-space:nowrap}.pin-tag{border-color:#d8bd68;background:#fff7d6;color:#7b5e18}.card-time{flex:0 0 auto;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}.card-title{font-size:19px;font-weight:500;word-break:break-all}.excerpt{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;color:#867b68;margin-top:10px;white-space:pre-wrap}.card-title.completed-title{text-decoration:line-through}.empty{padding:45px 12px;text-align:center}.section-title{display:block;font-size:19px;font-weight:500}.primary{background:#494032;color:#fff9e9;border-radius:16px;padding:13px 20px;margin:22px 0 10px}.actions{justify-content:flex-start;flex-wrap:wrap;margin-top:15px}.actions button{margin:0;flex:1;border-radius:14px;padding:11px}.actions picker{flex:1}.back{display:inline-flex;width:auto;border:0;background:transparent;text-align:left;padding:0;margin:0 0 20px;color:#867b68}.badge{display:inline-block;background:#f7e7ad;padding:5px 12px;border-radius:8px}.body-text{display:block;white-space:pre-wrap;word-break:break-all;line-height:1.9;margin:25px 0}.link{word-break:break-all;background:#fff;padding:16px;border-radius:14px;margin:12px 0;color:#83692e}.danger{color:#ae4b3b;background:#fff}.label{display:block;color:#867b68;margin:22px 0 10px}.form textarea{min-height:150px}.form .links-input{min-height:80px}.picker{display:flex;justify-content:space-between}.setting{padding:20px 0;border-bottom:1px solid #ece5d6}.done{margin:0;background:transparent;font-size:25px;padding:0 4px;color:#a4873e}.couple{display:flex;gap:20px;align-items:center;margin:35px 0}.avatar{width:65px;height:65px;background:#f7e7ad;border-radius:50%;display:flex;justify-content:center;align-items:center;font-size:24px}.heart{font-size:26px;color:#a4873e}.logout{margin-top:25px;background:transparent;color:#867b68}.invite-code{display:block;font-size:27px;letter-spacing:2px;text-align:center}.floating{position:fixed;bottom:calc(20px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:calc(100% - 48px);max-width:592px;display:flex;gap:12px;align-items:center;z-index:5}.dock{display:flex;background:#494032;border-radius:40px;padding:7px;flex:1;box-shadow:0 10px 24px #49403220;gap:4px}.dock button{display:flex;gap:9px;align-items:center;justify-content:center;flex:1;min-height:44px;padding:10px;background:transparent;color:#fff9e9;border-radius:30px;margin:0}.dock button.selected{background:#f7e7ad;color:#494032;flex:1.5}.add{width:58px;height:58px;flex-shrink:0;background:#f7e7ad;border-radius:50%;font-size:28px;display:flex;align-items:center;justify-content:center;margin:0}.nav-icon{width:16px;height:18px;position:relative}.nav-icon.note{border:1.5px solid currentColor;border-radius:3px}.nav-icon.note:after{content:'';position:absolute;left:4px;right:3px;top:5px;height:4px;border-top:1px solid currentColor;border-bottom:1px solid currentColor}.nav-icon.bell{border:1.5px solid currentColor;border-radius:9px 9px 3px 3px;height:15px}.nav-icon.bell:after{content:'';position:absolute;bottom:-4px;left:5px;width:4px;border-bottom:1.5px solid currentColor}.nav-icon.heart:before{content:'';position:absolute;font-size:24px;top:-8px;left:-3px}.notice{background:#f7e7ad;padding:13px;border-radius:12px;display:flex;justify-content:space-between;margin-top:18px}.login{padding-top:25px}.logo-mark{width:72px;height:72px;background:#f7e7ad;border-radius:22px;display:flex;align-items:center;justify-content:center;font-size:24px;transform:rotate(-6deg);margin-bottom:25px}.login-card{background:#fff;border-radius:24px;padding:23px;margin-top:30px}.consent{display:flex;gap:10px;font-size:12px;color:#867b68;line-height:1.8;align-items:flex-start}.check{flex-shrink:0;width:18px;height:18px;border:1px solid #d9cda9;border-radius:5px;margin-top:2px;display:flex;align-items:center;justify-content:center}.checked{background:#f7e7ad}.demo{margin-top:25px}.error{display:block;color:#ae4b3b;background:#fff0e9;padding:13px;border-radius:12px;margin-top:15px}.dev-label{text-align:center;color:#867b68;font-size:11px;margin-top:30px}@media(min-width:900px){.shell{padding-top:35px}.headline{font-size:34px}}
.feed-shell{display:flex;height:100vh;min-height:0;flex-direction:column;overflow:hidden;padding-bottom:calc(92px + env(safe-area-inset-bottom))}.feed-shell .header{flex:0 0 auto;margin-bottom:18px}.header-selection{width:100%}.feed-page{display:flex;min-height:0;flex:1;flex-direction:column}.feed-controls{flex:0 0 auto}.feed-controls .page-tabs{margin-bottom:10px}.selection-controls-muted .search,.selection-controls-muted .page-tabs{pointer-events:none;opacity:.55}.feed-scroll{height:0;min-height:0;flex:1;overflow:hidden}.feed-list{padding-bottom:16px}
.back{height:auto;min-height:0;line-height:1.6}.back::after{border:0}
.headline-line{display:block}
.muted,.eyebrow,.card-meta,.excerpt,.dev-label{color:#786d5b}.brand-sub{color:#786d5b}.card-time{font-variant-numeric:tabular-nums}
.dock button,.dock button.selected{flex:1 1 0;min-width:0;height:44px;min-height:44px;padding:0 4px;gap:4px;line-height:1;overflow:visible}.tab-icon-wrap{position:relative;display:flex;align-items:center;justify-content:center;width:20px;height:20px;flex:0 0 20px}.nav-icon{display:block;width:20px;height:20px;flex:0 0 20px;position:static}.nav-label{font-size:14px;line-height:20px;white-space:nowrap}.nav-badge{position:absolute;z-index:1;top:-8px;right:-4px;display:flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;border:2px solid #494032;border-radius:9px;background:#b84c3c;color:#fff;font-size:9px;font-weight:600;line-height:13px;white-space:nowrap}.dock button.selected .nav-badge{border-color:#f7e7ad}.plus-icon{width:18px;height:18px;position:relative}.plus-icon::before,.plus-icon::after{content:'';position:absolute;left:1px;top:8px;width:16px;height:2px;border-radius:2px;background:#494032}.plus-icon::after{transform:rotate(90deg)}.couple-heart{display:block;width:22px;height:22px;flex:0 0 22px}.setting-value{display:flex;align-items:center;gap:9px;color:#3e382d}.chevron-icon{width:8px;height:8px;border-top:1.5px solid #867b68;border-right:1.5px solid #867b68;transform:rotate(45deg);margin-right:3px}

/* Shared geometry: explicit dimensions prevent H5/mini-program/App defaults from shifting controls. */
.shell{padding-left:calc(24px + env(safe-area-inset-left));padding-right:calc(24px + env(safe-area-inset-right))}.shell button{font-size:14px;line-height:1.2}.shell button::after{border:0}
.header{justify-content:flex-start;min-height:44px;margin-bottom:24px}.headline{line-height:1.35}.section-title{line-height:1.45}
.primary{display:flex;align-items:center;justify-content:center;width:100%;height:48px;min-height:48px;padding:0 20px;line-height:1.4}.actions{gap:12px;margin-top:16px}.actions button{display:flex;align-items:center;justify-content:center;height:48px;min-height:48px;padding:0 14px;line-height:1.4}.search{min-height:50px}
.subnav{display:flex;align-items:center;justify-content:space-between;min-height:44px;margin-bottom:16px}.back{display:inline-flex;align-items:center;gap:7px;width:auto;height:44px;min-height:44px;padding:0;margin:0 0 16px;border:0;background:transparent;line-height:1.4}.subnav .back{margin:0}.back::after{border:0}.back-icon{width:9px;height:9px;border-left:1.5px solid #867b68;border-bottom:1.5px solid #867b68;transform:rotate(45deg);margin-left:3px}.badge{display:inline-flex;align-items:center;height:28px;padding:0 11px;line-height:1;border-radius:8px}.detail-page>.headline,.editor-page>.headline,.simple-page>.headline,.us-page>.headline{margin-top:0}
.form input,.search{height:50px;min-height:50px;padding:0 14px;line-height:1.5}.form textarea{padding:14px;line-height:1.6}.form input,.form textarea,.picker{overflow-wrap:anywhere}.picker{display:flex;align-items:center;min-height:50px}.picker-readonly{justify-content:space-between;background:#f4f0e7;color:#494032}.chevron-down{width:8px;height:8px;flex:0 0 8px;border-right:1.5px solid #786d5b;border-bottom:1.5px solid #786d5b;transform:rotate(45deg);margin:-4px 3px 0 12px}.attachment-button{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:48px;min-height:48px;margin:0;padding:0 16px;border:1px solid #ece5d6;background:#fff;line-height:1.4}.mini-plus-icon{width:14px;height:14px;position:relative}.mini-plus-icon::before,.mini-plus-icon::after{content:'';position:absolute;left:1px;top:6px;width:12px;height:1.5px;border-radius:2px;background:#494032}.mini-plus-icon::after{transform:rotate(90deg)}.editor-page .setting text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.editor-page .setting button{flex:0 0 auto;min-width:44px;height:44px;margin:0}
 .check{position:relative;width:20px;height:20px}.check.checked::after{content:'';position:absolute;left:50%;top:48%;width:5px;height:10px;border-right:2px solid #494032;border-bottom:2px solid #494032;transform:translate(-50%,-50%) rotate(45deg)}.done{display:flex;align-items:center;justify-content:center;width:44px;min-width:44px;height:44px;min-height:44px;margin:-8px -8px -8px 0;padding:0}.done::after{border:0}
.locked-tag{max-width:78px;overflow:hidden;border-color:#e4d8ca;background:#f4eee7;color:#8c675c;text-overflow:ellipsis}
.card-meta{gap:6px}.meta-tags{max-width:100%;overflow:hidden}.meta-tag{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}.card-time{max-width:50%;overflow:hidden;text-overflow:ellipsis}.done{margin:0!important}
.button-spinner{width:16px;height:16px;flex:0 0 16px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:button-spin .7s linear infinite}.status-spinner{margin-right:0;color:#a4873e}@keyframes button-spin{to{transform:rotate(360deg)}}
.notice{min-height:48px;align-items:center}.notice-action,.setting-value{display:flex;align-items:center;gap:8px}.link{overflow-wrap:anywhere}.card-title{line-height:1.45}.setting{min-height:56px;padding:16px 0}.profile-form .label{margin:18px 0 8px}.nickname-save{display:flex;align-items:center;justify-content:center;width:100%;height:48px;min-height:48px;margin:12px 0 0;border:1px solid #ece5d6;border-radius:14px;background:#fff;line-height:1.4}.us-page .couple{gap:18px;margin:28px 0}.us-page .avatar{width:56px;height:56px;font-size:22px}.us-page .pair-card{padding:18px}.bound-title{display:flex;align-items:center;gap:8px}.bound-title image{display:block;width:18px;height:18px}.logout{display:flex;align-items:center;justify-content:center;width:100%;height:44px;min-height:44px;margin:20px 0 8px;border:1px solid #ece5d6;background:transparent;line-height:1.4}.simple-page>.primary{margin-top:16px}.invite-code{font-variant-numeric:tabular-nums}.actions button:not(.primary),.danger{border:1px solid #ece5d6;background:#fff}
 .page-tabs{margin:16px 0 22px}.ask-page{padding-bottom:16px}.ask-kicker{display:flex;align-items:center;gap:7px;color:#786d5b;font-size:11px}.preview-dot{width:7px;height:7px;border-radius:50%;background:#9a7626;box-shadow:0 0 0 4px #f7e7ad}.ask-headline{margin-top:18px}.ask-subtitle{max-width:520px}.strategy-control{margin-top:20px}.strategy-hint{display:block;margin:8px 3px 0;color:#998d79;font-size:10px}.ask-composer{margin-top:17px;padding:16px 16px 12px;border:1px solid #ded5c4;border-radius:22px;background:#fff;box-shadow:0 8px 25px rgba(73,64,50,.05);transition:border-color .2s,box-shadow .2s}.ask-composer.focused{border-color:#b99a45;box-shadow:0 10px 30px rgba(137,108,40,.12)}.ask-composer textarea{display:block;width:100%;min-height:76px;padding:0;background:transparent;color:#3e382d;font-size:16px;line-height:1.7}.composer-footer{display:flex;align-items:center;justify-content:space-between;margin-top:9px;color:#a09480;font-size:10px}.composer-footer button{display:flex;align-items:center;justify-content:center;width:42px;height:42px;min-height:42px;margin:0;padding:0;border:0;border-radius:14px;background:#494032}.send-arrow{position:relative;width:16px;height:16px}.send-arrow::before{content:'';position:absolute;left:2px;top:7px;width:12px;height:1.5px;border-radius:2px;background:#fff9e9}.send-arrow::after{content:'';position:absolute;right:2px;top:4px;width:6px;height:6px;border-top:1.5px solid #fff9e9;border-right:1.5px solid #fff9e9;transform:rotate(45deg)}.scope-scroll{width:calc(100% + 48px);margin:14px -24px 0;white-space:nowrap}.scope-row{display:inline-flex;gap:8px;min-width:100%;padding:0 24px;box-sizing:border-box}.scope-row button{display:flex;align-items:center;justify-content:center;width:auto;height:38px;min-height:38px;flex:0 0 auto;margin:0;padding:0 15px;border:1px solid #e5dece;border-radius:19px;background:#fff;color:#786d5b;font-size:12px}.scope-row button.active{border-color:#494032;background:#494032;color:#fff9e9}.privacy-note{display:flex;align-items:flex-start;gap:10px;margin:15px 2px 0;color:#786d5b;font-size:11px;line-height:1.65}.lock-icon{position:relative;width:18px;height:18px;flex:0 0 18px;margin-top:1px}.lock-icon::before{content:'';position:absolute;z-index:0;left:5px;top:0;width:8px;height:9px;box-sizing:border-box;border:1.5px solid #9a7626;border-bottom:0;border-radius:5px 5px 0 0}.lock-icon::after{content:'';position:absolute;z-index:1;left:2px;bottom:1px;width:14px;height:11px;box-sizing:border-box;border:1.5px solid #9a7626;border-radius:3px;background:#faf8f2}.lock-keyhole{position:absolute;z-index:2;left:8px;bottom:5px;width:2px;height:4px;border-radius:2px;background:#9a7626}.section-row{display:flex;align-items:center;justify-content:space-between;margin:28px 2px 10px}.prompt-card{display:flex;align-items:center;gap:13px;width:100%;height:auto;min-height:62px;margin:9px 0;padding:12px 15px;border:1px solid #ece5d6;border-radius:17px;background:#fff;color:#494032;text-align:left;line-height:1.5}.prompt-card>text:nth-child(2){min-width:0;flex:1}.prompt-index{color:#ad8425;font-size:10px;font-weight:700}.prompt-arrow{width:8px;height:8px;flex:0 0 8px;margin-right:3px;border-top:1.5px solid #9b8d75;border-right:1.5px solid #9b8d75;transform:rotate(45deg)}.answer-preview{margin-top:25px;padding:20px;border:1px solid #efd98d;border-radius:22px;background:#fff9e9}.answer-heading{display:flex;align-items:center;gap:12px}.spark-mark{display:flex;align-items:center;justify-content:center;width:42px;height:42px;flex:0 0 42px;border-radius:14px;background:#f7e7ad;color:#80611c;font-size:19px}.answer-heading .block{margin:3px 0 0}.answer-copy{display:block;margin-top:16px;color:#6f6555;line-height:1.8}.answer-anatomy{margin-top:17px;border:1px solid #eadfbf;border-radius:15px;background:rgba(255,255,255,.66);overflow:hidden}.answer-anatomy>view{display:flex;align-items:center;gap:12px;min-height:46px;padding:0 14px;border-bottom:1px solid #eee4c8}.answer-anatomy>view:last-child{border-bottom:0}.answer-anatomy>view text:first-child{color:#ad8425;font-size:9px;font-weight:700}.model-card{margin-top:29px;padding:20px;border-radius:22px;background:#f1ede3}.model-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.model-label{display:block;margin-bottom:4px;color:#786d5b;font-size:11px}.model-status{display:inline-flex;align-items:center;height:27px;padding:0 9px;border-radius:9px;background:#f7e7ad;color:#765c20;font-size:10px;white-space:nowrap}.model-points{display:flex;flex-direction:column;gap:7px;margin:16px 0;color:#786d5b;font-size:11px}.model-points text{position:relative;padding-left:14px}.model-points text::before{content:'';position:absolute;left:1px;top:6px;width:5px;height:5px;border-radius:50%;background:#9a7626}.model-action{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:44px;min-height:44px;margin:0;border:1px solid #ded5c4;border-radius:14px;background:#fff;color:#494032;font-size:12px}
.preview-dot.ready{background:#6f874f;box-shadow:0 0 0 4px #e6edd9}.search-spinner{margin:0;color:#fff9e9}.search-state{display:flex;flex-direction:column;align-items:flex-start;padding:20px;margin-top:24px;border:1px solid #eadfbf;border-radius:21px;background:#fff9e9}.search-state .block{margin-bottom:0}.search-pulse{display:flex;align-items:center;gap:5px;height:20px;margin-bottom:12px}.search-pulse view{width:7px;height:7px;border-radius:50%;background:#9a7626;animation:search-wave 1.1s ease-in-out infinite}.search-pulse view:nth-child(2){animation-delay:.14s}.search-pulse view:nth-child(3){animation-delay:.28s}@keyframes search-wave{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-5px);opacity:1}}.search-error{border-color:#ead6cb;background:#fff7f2}.search-empty{border-color:#e5dece;background:#f4f0e7}.ai-error-code{display:block;margin-top:8px;color:#9a5144;font-family:monospace;font-size:10px;word-break:break-all}.retry-search{display:flex;align-items:center;justify-content:center;width:130px;height:44px;min-height:44px;margin:16px 0 0;border:0;border-radius:13px;background:#494032;color:#fff9e9}.answer-result{padding:20px;margin-top:24px;border:1px solid #efd98d;border-radius:22px;background:#fff9e9}.answer-result.model-answer{border-color:#e5dece;background:#fff}.answer-result.result-list-only{padding:0;border-color:#e5dece;background:#fff;overflow:hidden}.answer-meta,.answer-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;color:#887b65;font-size:10px}.answer-mode{display:inline-flex;align-items:center;height:26px;padding:0 9px;border-radius:8px;background:#f7e7ad;color:#765c20;font-weight:600}.answer-result>.answer-copy{margin-top:18px;color:#494032;font-size:15px;line-height:1.9;white-space:pre-wrap;word-break:break-word}.answer-disclaimer{padding:12px 14px;margin-top:18px;border-radius:12px;background:#f4f0e7;color:#857967;font-size:11px;line-height:1.65}.result-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 16px;border-bottom:1px solid #ece5d6}.result-heading>view{display:flex;align-items:baseline;gap:8px;min-width:0}.result-source{color:#8d816d;font-size:10px;white-space:nowrap}.citation-list{background:#fff}.citation-card{display:grid;grid-template-columns:auto minmax(0,1fr) auto 9px;align-items:center;gap:9px;width:100%;height:56px;min-height:56px;margin:0;padding:0 15px;border:0;border-bottom:1px solid #f0ebdf;border-radius:0;background:#fff;color:#494032;text-align:left}.citation-card:last-child{border-bottom:0}.citation-kind{display:inline-flex;align-items:center;justify-content:center;height:23px;padding:0 7px;border-radius:7px;background:#f4f0e5;color:#806a37;font-size:10px;line-height:1;white-space:nowrap}.citation-title{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600}.citation-subtitle{display:block;max-width:92px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#867b68;font-size:10px}.citation-arrow{width:8px;height:8px;margin-right:2px;border-top:1.5px solid #9b8d75;border-right:1.5px solid #9b8d75;transform:rotate(45deg)}.continue-model{display:flex;align-items:center;justify-content:center;width:calc(100% - 30px);height:44px;min-height:44px;margin:14px 15px;border:0;border-radius:13px;background:#494032;color:#fff9e9;font-size:12px}.answer-footer{padding-top:15px;margin-top:17px;border-top:1px solid #eadfbf;flex-wrap:wrap}.model-card.unavailable{background:#f4eee7}.model-card.unavailable .model-status{background:#eadfd4;color:#875646}.status-error{display:block;margin:-3px 0 14px;color:#8c523f;font-size:11px;line-height:1.6}
.muted,.eyebrow,.label,.back,.logout,.brand-sub,.card-meta{color:#786d5b}.chevron-icon{border-color:#786d5b}
 .row .card-title{min-width:0}.login{padding-top:0}.login-card{padding:20px;margin-top:0;border:1px solid #ece5d6;border-radius:20px}.platform-tip{display:flex;align-items:center;justify-content:center;min-height:48px;margin:18px 0 8px;border:1px solid #ece5d6;border-radius:14px;background:#f7e7ad;color:#494032}.auth-tabs{margin:14px 0 12px}.existing-account-note{padding:10px 12px;margin-bottom:10px;border-radius:12px;background:#fff8df;color:#6f6041;font-size:11px;line-height:1.6}.existing-account-note text{display:block}.existing-account-note text:first-child{margin-bottom:2px;color:#494032;font-weight:600}.auth-form{display:flex;flex-direction:column;gap:6px}.auth-label{display:block;margin-top:4px;color:#786d5b;font-size:12px}.auth-form input{width:100%;height:48px;padding:0 14px;border:1px solid #ece5d6;border-radius:14px;background:#faf8f2;color:#3e382d}.auth-note{display:block;padding:9px 11px;border-radius:11px;background:#f4eee7;color:#8c523f;font-size:11px;line-height:1.55}.register-warning{margin-bottom:8px}.login-card>.primary{margin:14px 0 10px}.login-card .consent{line-height:1.65}.login-legal-links{margin-top:3px}
.floating{isolation:isolate;left:calc(50% + (env(safe-area-inset-left) - env(safe-area-inset-right))/2);bottom:calc(16px + env(safe-area-inset-bottom));width:calc(100% - 48px - env(safe-area-inset-left) - env(safe-area-inset-right))}.floating::before{content:'';position:absolute;z-index:-1;left:-12px;right:-12px;top:-30px;bottom:-16px;background:linear-gradient(180deg,rgba(250,248,242,0),#faf8f2 42%);pointer-events:none}.dock,.add{height:58px}.add{padding:0}.add::after{border:0}
@media(max-width:375px){.shell{padding-left:calc(20px + env(safe-area-inset-left));padding-right:calc(20px + env(safe-area-inset-right))}.floating{width:calc(100% - 40px - env(safe-area-inset-left) - env(safe-area-inset-right))}.scope-scroll{width:calc(100% + 40px);margin-left:-20px;margin-right:-20px}.scope-row{padding:0 20px}}
@media(max-width:340px){.brand-lockup{gap:4px}.brand-sub{margin-left:5px;font-size:9px;letter-spacing:1.3px}.dock button{gap:3px;padding:0 2px}.nav-label{font-size:12px}.citation-card{padding-left:11px;padding-right:11px}}
@media(max-height:640px){.shell:not(.feed-shell) .floating{position:relative;left:auto;bottom:auto;width:100%;margin-top:20px;transform:none}.shell:not(.feed-shell) .floating::before{display:none}}
.header{justify-content:space-between}.header-tools{display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0}.library-trigger{display:flex;align-items:center;justify-content:center;gap:5px;width:auto;height:44px;min-height:44px;flex:0 0 auto;margin:0;padding:0 8px;border:1px solid #e7dfcf;border-radius:14px;background:#fff;color:#625744;font-size:12px;line-height:1}.library-trigger::after{border:0}.library-trigger image{display:block;width:18px;height:18px}.header-tool-pressed{transform:scale(.97);opacity:.86}
@media(max-width:340px){.header .brand-sub{display:none}.header-tools{gap:3px}.library-trigger{gap:3px;padding:0 6px}}
/* #ifdef APP-PLUS */
.shell{padding-top:calc(12px + var(--status-bar-height))}
/* #endif */
/* #ifdef MP-WEIXIN */
.shell{padding-top:calc(8px + var(--status-bar-height))}.header{padding-right:96px}
.feed-search{display:flex;align-items:center;gap:10px;margin:25px 0 15px}
.feed-search .search{flex:1;min-width:0;margin:0}
/* #endif */
</style>
