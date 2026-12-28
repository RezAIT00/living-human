import { bind, clamp, ids, mix, rot, Rig, sides, sign, smooth, v, X, Y, Z } from './rig'
import { grip, legIK, kneeMotion, type Locomotion } from './locomotion'
import { armTarget } from './feeding'
import plantar from './plantar.json'
import kneeling from './kneeling.json'

// Coordinates in millimetres relative to the standing footprint. One set
// of constraints lowers through the right hip. The other goes over the right
// elbow, palm and knee. The same righting sequence is available to falls.
type Root=[number,number,number,number,number,number,number,number,number]
type Foot=[number,number,number,number,number,number,number,number]
type Hand=[number,number,number,number,number,number,number]
interface Frame{
  t:number
  // pelvis x y z, pitch twist lateral lean, spine pitch lateral lean, head
  hip:Root
  // ankle x y z, pitch yaw roll, knee pole lateral and vertical
  R:Foot;L:Foot
  // wrist x y z, palm pitch yaw roll, reach weight
  r:Hand;l:Hand
}
const start:Frame={t:0,hip:[0,859,-5,0,0,0,0,0,0],
  R:[-73,74,-36,0,-5,0,-.08,0],L:[73,74,-36,0,5,0,.08,0],
  r:[-228,860,35,0,32,0,0],l:[228,860,35,0,-32,0,0]}
const bed:Frame={t:1,hip:[0,143,-12,-90,0,0,0,0,15],
  R:[-108,84.44,767,-70,-11,0,0,1],L:[108,84.44,767,-70,11,0,0,1],
  r:[-325,27,-48,107,-199,0,1],l:[325,27,-48,107,-161,0,1]}
const planted:Foot=[-138,74.44,-24,0,-9,0,-.43,.27]
const lead:Foot=[112,74.44,-13,0,11,0,.25,.20]
const palm:Hand=[-228,27,-379,105,-38,0,1]
const hip:Frame={t:.557,hip:[-28,98,-305,-42,-9,11,23,16,4],
  R:[-90,78,65,-10,-23,0,-.5,.86],L:[133,80,111,-14,13,0,.22,.85],
  r:[-194,27,-442,108,-38,0,1],l:[260,229,-29,79,-110,-10,1]}
const down:Frame[]=[
  start,
  {t:.13,hip:[-4,764,-81,14,0,0,14,0,-14],
    R:planted,L:[112,74,-13,0,11,0,.17,.2],
    r:[-270,813,210,-48,38,-10,.56],l:[274,815,232,-53,-41,10,.56]},
  {t:.28,hip:[18,513,-167,25,0,6,16,7,-14],
    R:planted,L:lead,
    r:[-293,515,80,7,38,-5,.93],l:[275,775,447,-63,-50,15,.86]},
  {t:.376,hip:[41,333,-164,9,-7,15,25,25,-8],
    R:planted,L:lead,
    r:[-251,102,-260,63,-14,0,1],l:[191,663,448,-45,-60,12,1]},
  {t:.414,hip:[40,198,-279,-17,-8,18,34,31,0],
    R:[-154,74,-27,0,-19,0,-.64,.64],L:[114,74.44,-1,0,11,0,.25,.20],
    r:palm,l:[141,559,343,-30,-59,10,1]},
  hip,
  {t:.643,hip:[-25,108,-206,-48,-16,7,12,10,9],
    R:[-97,84,181,-22,-20,0,-.41,.95],L:[133,86,338,-31,13,0,.19,.98],
    r:[-194,27,-442,108,-38,0,1],l:[143,27,-492,107,-165,0,1]},
  {t:.74,hip:[-10,137,-134,-62,-24,3,12,7,11],
    R:[-103,88,369,-34,-18,0,-.25,1],L:[133,90,568,-48,13,0,.15,1],
    r:[-195,27,-411,108,-38,0,1],l:[143,27,-492,107,-165,0,1]},
  {t:.819,hip:[0,140,-55,-78,-12,3,8,4,13],R:[-109,90,559,-57,-13,0,-.14,1],L:[118,88,685,-60,12,0,.1,1],r:[-358,28,-245,107,-103,0,1],l:[294,27,-201,107,-165,0,1]},
  {t:.89,hip:[0,146,-24,-84,-10,0,4,0,14],
    R:[-113,87,670,-65,-12,0,-.1,1],L:[110,85,763,-69,11,0,0,1],
    r:[-352,27,-148,109,-184,0,1],l:[323,27,-119,107,-165,0,1]},
  bed
]
const kickstand:Hand=[-224,27,-438,109,-191,0,1]
const knee:Foot=[-194,189,-285,64,-8,0,-.94,-.8]
const front:Foot=[115,74.44,205,0,14,0,.25,.06]
const up:Frame[]=[
  {...bed,t:0},
  {t:.13,hip:[0,144,-19,-86,-10,0,7,3,12],
    R:[-132,91,530,-44,-13,0,-.37,1],L:[70,93,389,-32,6,0,-.15,1],
    r:[-348,27,-195,109,-190,0,1],l:[272,28,-197,107,-161,0,1]},
  {t:.201,hip:[-9,143,-40,-79,-39,0,9,4,10],R:[-165,80,410,-41,-37,28,-1.51,1],L:[10,108,397,-24,-14,24,-.83,1],r:[-202,27,-396,109,-190,0,1],l:[224,28,-261,106,-151,0,1]},
  {t:.26,hip:[-18,161,-55,-74,-66,0,9,6,6],
    R:[-188,68,360,-37,-56,58,-3,.8],L:[-32,95,392,-20,-41,41,-2,.82],
    r:[-188,27,-440,109,-191,0,1],l:[-126,220,-229,72,-141,3,1]},
  {t:.39,hip:[-54,148,-98,-41,-46,10,22,13,1],
    R:[-231,93,249,-5,-65,43,-3,.55],L:[81,84,345,-19,-8,0,-.41,.95],
    r:kickstand,l:[-138,331,169,25,-100,11,1]},
  {t:.51,hip:[-40,188,-79,-3,-13,18,26,29,-6],
    R:[-360,156,-83,33,-61,25,-3.9,-.3],L:front,
    r:[-407,27,-228,109,-191,0,1],l:[62,472,382,-29,-34,8,.94]},
  {t:.61,hip:[-10,310,-76,16,-8,20,36,34,-12],
    R:knee,L:front,r:[-419,27,48,109,-184,0,1],l:[172,530,387,13,-12,7,.95]},
  {t:.70,hip:[100,441,-69,18,-8,5,19,10,-13],
    R:[-158,186,-291,60,-5,0,-.22,-.46],L:front,
    r:[-313,372,179,42,-270,-12,.87],l:[218,544,405,19,-27,14,.88]},
  {t:.80,hip:[91,598,36,16,0,2,13,3,-9],
    R:[-106,160,-238,38,-7,0,-.17,-.01],L:front,
    r:[-180,588,237,-3,-317,-7,.62],l:[227,657,411,-21,-47,4,.72]},
  {t:.858,hip:[48,696,52,15,0,1,11,0,-8],
    R:[-94,94,-126,8,-8,0,-.10,0],L:[111,87,183,5,11,0,.17,.06],
    r:[-207,673,194,-10,-317,0,.48],l:[233,733,288,-22,-44,5,.49]},
  {t:.9,hip:[33,758,60,12,0,0,9,0,-6],
    R:planted,L:[108,105,149,11,8,0,.1,.08],
    r:[-219,729,140,-14,-315,0,.36],l:[233,775,230,-25,-41,5,.39]},
  {...start,t:1,r:[-228,860,35,0,-328,0,0]}
]

// Shape-preserving tangents keep contact plateaus exactly flat.
function between(knots:Frame[],t:number){
  let i=0
  while(i+2<knots.length&&knots[i+1].t<t)i++
  const a=knots[i],b=knots[i+1],prev=knots[Math.max(i-1,0)],next=knots[Math.min(knots.length-1,i+2)]
  const dt=b.t-a.t,u=clamp((t-a.t)/dt),h=u*u*(3-2*u)
  const slope=(a:number,b:number)=>a*b>0?2*a*b/(a+b):0
  return (k:'hip'|'r'|'l'|'R'|'L')=>a[k].map((x,j)=>{
    const y=b[k][j],m=y-x
    const left=slope(m,(x-prev[k][j])*dt/Math.max(1e-5,a.t-prev.t))
    const right=slope(m,(next[k][j]-y)*dt/Math.max(1e-5,next.t-b.t))
    return mix(x,y,h)+u*(1-u)*((1-u)*left-u*right)
  })
}

function jointCurve(rows:number[][],index:number){
  const u=clamp(index,0,rows.length-1),i=Math.min(Math.floor(u),rows.length-2),f=u-i
  return (k:number)=>{
    const a=rows[i][k],b=rows[i+1][k]
    const c=rows[Math.max(0,i-1)][k],d=rows[Math.min(rows.length-1,i+2)][k]
    return mix(a,b,f)+.5*f*(1-f)*((1-f)*(2*a-c-b)+f*(2*b-a-d))
  }
}

// During the rise, take weight on the toe pads before rolling onto the
// metatarsal heads. Corrections every four 120 Hz samples, fitted to the
// weighted skin. Ankle and knee rotations compensate for toe extension.
function forefoot(r:Rig,frame:number){
  if(frame<=300||frame>=408)return
  const at=jointCurve(plantar,(frame-300)/4)
  const knee=at(0),flex=at(1),bank=at(2),toe=at(3),big=at(4)
  r.local.shin_R.multiply(rot(r.axes[ids.shin_R][0],knee))
  r.angles.shin_R[0]+=knee
  const foot=r.axes[ids.foot_R]
  r.local.foot_R.premultiply(rot(foot[0],flex).multiply(rot(foot[1],bank)))
  r.angles.foot_R[0]+=flex
  r.angles.foot_R[1]+=bank
  r.rotate('toes_R',toe)
  r.rotate('hallux_R',big)
}

// A constrained seven-angle fit to the eight-influence knee and plantar
// surface. The shin hinges on the measured condylar line. Fitting both
// contacts together avoids spinning the femur to follow an ankle target.
function rollKnee(r:Rig,t:number){
  const frame=t*riseTime*120
  const weight=smooth(60,96,frame)*smooth(407,363,frame)
  if(!weight)return forefoot(r,frame)
  const sample=jointCurve(kneeling,(frame-60)/8)
  const bend=sample(4)
  function pose(key:string,flex:number,abduction=0,axial=0){
    const axis=r.axes[ids[key]]
    const next=rot(axis[0],flex).multiply(rot(axis[1],abduction)).multiply(rot(axis[2],axial))
    r.local[key].slerp(next,weight)
    const old=r.angles[key]
    r.read(key,mix(old[0],flex,weight),mix(old[1],abduction,weight),mix(old[2],axial,weight))
  }
  pose('thigh_R',sample(1),sample(2),sample(3))
  pose('shin_R',bend)
  // As the planted toe rolls onto the foot, compensate for the arc
  // between the fitted kneel and the bipedal ankle solution.
  pose('foot_R',sample(5)+2.3*smooth(362,383,frame)*smooth(405,390,frame),sample(6),sample(7))
  forefoot(r,frame)
  kneeMotion(r,'R',r.angles.shin_R[0],0)
}

export const lowerTime=3.55, riseTime=3.85
export function transfer(r:Rig,w:Locomotion,t:number,rising:boolean){
  const pose=between(rising?up:down,t)
  const [x,y,z,pitch,twist,lean,curl,side,nod]=pose('hip')
  const blend=smooth(0,.095,rising?1-t:t),bedside=smooth(.76,1,rising?1-t:t)
  const yaw=rot(Y,w.heading)
  const loc=v(x,y,z).multiplyScalar(.001).applyQuaternion(yaw)
  const root=yaw.clone().multiply(rot(X,pitch)).multiply(rot(Y,twist)).multiply(rot(Z,lean))
  // In half-kneeling, roll the pelvis back around the common hip axis
  // rather than forcing the thigh into the sitting bone. Recover the
  // forward lean over several lumbar joints while keeping the palm down.
  const phase=rising?t*riseTime*120:0
  const rollBack=(3.8*smooth(199,228,phase)+3.7*smooth(227,260,phase))*smooth(328,282,phase)
  if(rollBack)root.multiply(rot(X,-rollBack))
  r.local.pelvis.slerp(root,blend)
  r.offset.pelvis.lerp(loc.sub(bind.pelvis),blend)
  r.read('pelvis',pitch-rollBack,lean,twist+w.heading)
  for(const [region,count,f] of [['L',5,.62],['T',12,.38],['C',7,-.4]] as const){
    for(let i=1;i<=count;i++){
      const key=region+i,a=r.angles[key]
      const flex=region==='C'?mix(-curl*.50/count,-(i>=5?33:14)/count,bedside):curl*f/count
      const shift=region==='L'?rollBack*[.07,.105,.17,.39,.52][i-1]:0
      r.rotate(key,mix(a[0],flex+shift,blend),mix(a[1],-side*f/count,blend),mix(a[2],0,blend))
    }
  }
  r.rotate('head',mix(r.angles.head[0],nod,blend))
  r.update('pelvis')
  for(const s of sides){
    const [px,py,pz,roll,turn,bank,ab,up]=pose(s)
    const ankle=v(px,py,pz).multiplyScalar(.001).applyQuaternion(yaw)
    const orientation=yaw.clone().multiply(rot(Y,turn)).multiply(rot(Z,bank)).multiply(rot(X,roll))
    // As the hips drop past the knees, release the leading heel. Keep
    // the metatarsal heads fixed until the palm accepts the load.
    const lift=!rising&&s==='L'?21*smooth(.185,.332,t)*smooth(.402,.36,t):0
    if(lift){
      const lever=bind.toes_L.clone().sub(bind.foot_L)
      ankle.add(lever.clone().applyQuaternion(orientation))
      orientation.multiply(rot(X,lift))
      ankle.sub(lever.applyQuaternion(orientation))
    }
    // Bring the loaded knee into line with the leading ankle before
    // rising. The floor target, right knee and right toe stay fixed.
    const track=s==='L'?.124*smooth(210,274,phase)*smooth(377,314,phase):0
    const pole=v(ab-track,up,1).applyQuaternion(yaw)
    legIK(r,s,ankle,pole,orientation,w.pressure[s]*clamp(1-Math.abs(roll)/30),0,yaw)
    if(lift){
      r.rotate('toes_L',lift)
      r.rotate('hallux_L',lift)
    }
    if(rising&&s==='R'){
      rollKnee(r,t)
      if(rollBack){
        r.local.thigh_R.premultiply(rot(X,rollBack))
        r.angles.thigh_R[0]-=rollBack
      }
    }
    const [ax,ay,az,tilt,angle,slope,reach]=pose(s==='R'?'r':'l')
    const shoulder='upperarm_'+s
    const mixArm=bedside
    const aa=r.angles[shoulder]
    r.rotate(shoulder,mix(aa[0],-14.4,mixArm),mix(aa[1],5.7,mixArm),mix(aa[2],23,mixArm))
    r.rotate('forearm_'+s,mix(r.angles['forearm_'+s][0],1.2,mixArm))
    const wrist=r.angles['hand_'+s]
    r.rotate('radius_'+s,0,0,mix(r.angles['radius_'+s][2],mix(mix(50,14.2,mixArm),110,reach),blend))
    r.rotate('hand_'+s,mix(wrist[0],mix(-6,4,mixArm),blend),mix(wrist[1],mix(-7,-12.9,mixArm),blend))
    grip(r,s,.22*(1-reach),blend)
    if(reach>.02){
      const open=smooth(190,46,ay)*reach
      for(const [k,digit] of ['index','middle','ring','little'].entries()){
        r.rotate(digit+'1_'+s,mix(r.angles[digit+'1_'+s][0],-17,open),(6-4*k)*open)
      }
      r.rotate('thumb0_'+s,8*open,18*open,4*open)
    }
  }
  r.forward()
  for(const s of sides){
    // Keep the supporting palm down through the transfer to the knee.
    const delay=rising&&s==='R'?.009*smooth(.548,.609,t)*smooth(.683,.632,t):0
    const [ax,ay,az,tilt,angle,slope,reach]=(delay?between(up,t-delay):pose)(s==='R'?'r':'l')
    if(reach<=0)continue
    const goal=v(ax,ay,az).multiplyScalar(.001).applyQuaternion(yaw)
    // Carry the free arm around the rib cage as the trunk rolls. A
    // straight interpolation between the two palm targets crosses the ribs.
    const carry=rising&&s==='L'?smooth(.192,.252,t)*smooth(.423,.333,t):0
    if(carry){
      const arc=v(.267,-.293,mix(-.196,.331,smooth(.192,.369,t)))
      goal.lerp(arc.applyQuaternion(r.world.T5).add(r.pos.T5),carry)
    }
    // Sweep the free forearm above the flexed lead knee during the roll.
    // After push-off, leave room for each hand to clear its own thigh.
    if(rising){
      const outside=s==='L'?smooth(105,162,phase)*smooth(433,377,phase):smooth(322,385,phase)*smooth(456,420,phase)
      const forward=s==='L'?smooth(151,236,phase)*smooth(369,308,phase):0
      const arc=s==='L'?smooth(123,176,phase)*smooth(254,215,phase):0
      goal.add(v((s==='L'?.123:-.081)*outside+.044*arc,.051*forward+.286*arc,.059*forward+.037*arc).applyQuaternion(yaw))
    }
    const sweep=s==='R'?(rising?81*smooth(.345,.523,t)*smooth(.650,.535,t):
      -30*smooth(.443,.626,t)*smooth(.808,.735,t)):0
    const rightBrace=!rising&&s==='R'
    const palmYaw=rightBrace?mix(angle+sweep,mix(191,161,smooth(.737,.97,t)),smooth(0.233,0.403,t)):angle+sweep
    // Roll off the pads as the wrist settles onto the floor.
    const roll=rising&&s==='R'?16.1*smooth(.611,.633,t)*smooth(.707,.658,t):0
    const pad=rightBrace?5.35*smooth(.388,.396,t)*smooth(.409,.396,t):-roll
    const palm=yaw.clone().multiply(rot(Y,palmYaw)).multiply(rot(X,tilt+pad)).multiply(rot(Z,slope))
    const support=rising?(s==='R'?smooth(.401,.326,t):smooth(.08,.032,t)):smooth(.85,.91,t)
    const elbowY=support?.047:undefined
    const elbow=v(.92*sign(s),mix(-.3,.12,smooth(.69,.87,rising?1-t:t)),-.57).applyQuaternion(yaw)
    if(carry)elbow.lerp(v(1,-.18,-.39).applyQuaternion(r.world.T5),carry)
    armTarget(r,s,goal,elbow,palm,reach,{
      elbowY,weight:support,
      axial:rightBrace?-3+156*smooth(0.239,0.409,t)-44*smooth(.58,.897,t):undefined
    })
  }
  r.forward()
}
