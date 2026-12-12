import { randomUUID } from 'node:crypto';
import { detect } from './detect.mjs';
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value);
const WINDOW=600000, DAY=86400000;
export function createAgentAudit({now=()=>Date.now(),maxScopes=100,maxEvents=200}={}){
  if(!Number.isInteger(maxScopes)||maxScopes<1||maxScopes>100||!Number.isInteger(maxEvents)||maxEvents<40||maxEvents>200)throw Error('AUDIT_CONFIG_INVALID');
  const scopes=new Map(),startedAt=new Date(now()).toISOString();
  function entry(subjectId,projectId,create=false){
    if(!id(subjectId)||!id(projectId))throw Error('AUDIT_SCOPE_INVALID');
    const key=projectId+'|'+subjectId;
    let value=scopes.get(key);
    if(!value&&create){
      if(scopes.size>=maxScopes)scopes.delete(scopes.keys().next().value);
      value={subjectId,projectId,events:[],sessions:new Set(),reads:[],alertedAt:null,dropped:0};scopes.set(key,value);
    }
    if(value){const cutoff=now()-DAY;value.events=value.events.filter(row=>Date.parse(row.at)>=cutoff);scopes.delete(key);scopes.set(key,value);}
    return value;
  }
  function add(value,{kind,summary,ruleId,ruleText,evidence,session='unknown'}){
    const at=new Date(now()).toISOString();
    value.events.push({id:'bridge-'+randomUUID(),kind,at,appId:'local-agent-bridge',summary,
      evidence:evidence.map((text,i)=>({id:'e-'+randomUUID(),text})),rules:[{id:ruleId,text:ruleText}],
      state:{access:'unknown',session:session==='active'?'active':'unknown',device:'unknown'},supportedActions:[],
      subjectId:value.subjectId,projectId:value.projectId});
    if(value.events.length>maxEvents){value.dropped+=value.events.length-maxEvents;value.events=value.events.slice(-maxEvents);}
  }
  function recordContext({subjectId,projectId,sessionId,sessionStatus}){
    if(!id(sessionId)||!['active','unknown'].includes(sessionStatus))throw Error('AUDIT_CONTEXT_INVALID');
    const value=entry(subjectId,projectId,true);
    // Internal identity rechecks must not manufacture new user actions on every refresh.
    const key=sessionId+'|'+sessionStatus;
    if(value.sessions.has(key))return;
    if(value.sessions.size>=50)value.sessions.delete(value.sessions.values().next().value);
    value.sessions.add(key);
    add(value,{kind:'access',summary:'[로컬 연결] 인증 세션을 이 기록 서버에서 처음 확인했습니다.',
      ruleId:'bridge-verified-context',ruleText:'기존 자료실 인증 검증을 통과한 본인 범위만 기록합니다.',
      evidence:['현재 계정 검증과 온라인 계정 확인을 통과했습니다. 업무 앱 접근 허용 판정은 아닙니다.',
        '이 기록은 현재 로컬 연결 서버가 관측한 정보이며 과거 전체 접속 기록이 아닙니다.'],session:sessionStatus});
  }
  function recordDevices({subjectId,projectId,returned,truncated}){
    if(!Number.isSafeInteger(returned)||returned<0||returned>100||typeof truncated!=='boolean')throw Error('AUDIT_INPUT_INVALID');
    const value=entry(subjectId,projectId,true),time=now();
    add(value,{kind:'access',summary:'[로컬 연결] 본인 등록 기기 목록 조회를 확인했습니다.',
      ruleId:'bridge-own-device-read',ruleText:'서버가 검증한 본인 owner_id로만 기기 등록표를 읽습니다.',
      evidence:['등록 목록 응답에 '+returned+'개가 포함됐습니다'+(truncated?'(100개 초과 등록은 생략됨).':'.'),
        '등록 승인은 기기 보안 준수나 SDP 접근 허용의 증거가 아닙니다.']});
    value.reads=value.reads.filter(row=>time-Date.parse(row.at)<=WINDOW);
    value.reads.push({at:new Date(time).toISOString(),method:'GET',identity:{sub:subjectId}});
    value.reads=value.reads.slice(-121);
    const detection=detect(value.reads);
    if(detection.action==='propose_revocation'&&(value.alertedAt===null||time-value.alertedAt>WINDOW)){
      value.alertedAt=time;
      add(value,{kind:'xdr',summary:'[로컬 규칙·참고] 본인 등록 조회 빈도가 10분 기준을 초과했습니다.',
        ruleId:'bridge-burst-read-120',ruleText:'같은 주체의 확인된 등록 목록 GET 조회 121건이 10분 안에 모이면 참고 경보를 남깁니다.',
        evidence:['현재 연결 서버에서 실제 관측한 최근 등록 목록 GET 121건으로 기존 detect 규칙을 평가했습니다.',
          '계정 검증을 위한 내부 재조회와 기록 목록 조회는 이 빈도에 포함하지 않습니다.',
          '공격·침해 확정이나 외부 XDR 탐지가 아닙니다. 차단·회수·조치는 실행하지 않았습니다.']});
    }
  }
  function read({subjectId,projectId}){
    const value=entry(subjectId,projectId);
    const rows=value?.events??[];
    return {schema:'kriptea.defense.events.v1',projectId,subjectId,checkedAt:new Date(now()).toISOString(),
      source:'local-bridge-observed',memoryOnly:true,startedAt,retentionHours:24,retainedLimit:maxEvents,
      dropped: value?.dropped??0,totalRetained:rows.length,limit:40,truncated:rows.length>40,
      events:structuredClone(rows.slice(-40).reverse())};
  }
  return Object.freeze({recordContext,recordDevices,read});
}
