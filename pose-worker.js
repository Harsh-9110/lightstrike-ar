// Loaded only after a player opts into the 1v1 experiment.
(async()=>{
  const root="https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const {FilesetResolver,PoseLandmarker}=await import(root+"/vision_bundle.mjs");
  const files=await FilesetResolver.forVisionTasks(root+"/wasm");
  const pose=await PoseLandmarker.createFromOptions(files,{
    baseOptions:{modelAssetPath:"https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"},
    numPoses:2,runningMode:"VIDEO",minPoseDetectionConfidence:.65,minPosePresenceConfidence:.6
  });
  self.onmessage=({data:{frame,id}})=>{
    try{
      const all=pose.detectForVideo(frame,performance.now()).landmarks;
      let box=null;
      if(all.length===1){
        const points=[11,12,23,24].map(i=>all[0][i]);
        if(points.every(p=>p.visibility>.55)){
          const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
          const x=Math.min(...xs),y=Math.min(...ys),width=Math.max(...xs)-x,height=Math.max(...ys)-y;
          if(width>.04&&height>.08)box=[x-width*.15,y,width*1.3,height];
        }
      }
      postMessage({id,box});
    }catch(e){postMessage({fail:true})}finally{frame.close()}
  };
  postMessage({ready:true});
})().catch(()=>postMessage({fail:true}));
