"use client";
import { useMemo, useSyncExternalStore, useState } from "react";
import { fieldKey, sameBoundary } from "@/lib/rotation/snapshot";

const FIELDS="agrimetry:global-farm-map:v1";
const SELECTED="agrimetry:vegetation:selected-field:v1";
const subscribe = notify => {
  window.addEventListener("storage",notify);
  window.addEventListener("agrimetry-field",notify);
  return () => {
    window.removeEventListener("storage",notify);
    window.removeEventListener("agrimetry-field",notify);
  };
};
function read() {
  try { return JSON.stringify([localStorage.getItem(FIELDS),localStorage.getItem(SELECTED)]); }
  catch { return "unavailable"; }
}
function parse(raw) {
  if (!raw) return {fields:[],id:""};
  try {
    const [list,selection]=JSON.parse(raw);
    const valid=f=>["Polygon","MultiPolygon"].includes(f?.geometry?.type) && Array.isArray(f.geometry.coordinates);
    const selected=JSON.parse(selection || "null");
    const fields=JSON.parse(list || "[]").filter(valid);
    if (!list && valid(selected)) fields.push(selected);
    const index=fields.findIndex((f,i)=>valid(selected) && (fieldKey(f,i)===fieldKey(selected) || sameBoundary(f.geometry,selected.geometry)));
    const i=Math.max(0,index);
    return {fields,id:fields.length?fieldKey(fields[i],i):""};
  } catch { return {fields:[],id:"",error:"Could not read stored fields. Check browser storage and reopen the map."}; }
}

// Re-mount on boundary changes so previous requests cannot fill another field's page.
export default function FieldWorkspace({component:Panel}) {
  const raw=useSyncExternalStore(subscribe,read,()=>null);
  const {fields,id,error}=useMemo(()=>parse(raw),[raw]);
  const [temporary,setTemporary]=useState(null);
  if (raw===null) return <p role="status">Loading saved fields…</p>;
  const selectedFieldId=temporary??id;
  const field=fields.find((f,i)=>fieldKey(f,i)===selectedFieldId);
  function selectField(value) {
    const feature=fields.find((f,i)=>fieldKey(f,i)===value);
    if (!feature) return;
    try {
      localStorage.setItem(SELECTED,JSON.stringify(feature));
      setTemporary(null);
      window.dispatchEvent(new Event("agrimetry-field"));
    } catch {setTemporary(value);}
  }
  return <div className="field-workspace">
    {(error || temporary!==null) && <p role="alert">{error || "Selection is temporary because browser storage is full."}</p>}
    <Panel key={JSON.stringify([selectedFieldId,field?.geometry])}
      fields={fields} selectedFieldId={selectedFieldId} selectField={selectField} field={field}/>
  </div>;
}
