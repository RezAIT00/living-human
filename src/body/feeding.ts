import { Matrix4, Vector3, Quaternion } from 'three/webgpu'
import grasps from './grasp.json'
import type { Bolus } from '../physio/fields'
import type { BodyState, Ctx } from '../core/contracts'
import { bind, clamp, elbow, ids, limbLength, mix, q, rad, Rig, rot, smooth, tau, v, X, Y, Z } from './rig'
import { tableOrigin,plateOrigin,fruitBase,pickupLead } from './serving'
import { grip, type Locomotion } from './locomotion'

type Support={
  elbowY?:number
  weight?:number
  axial?:number
  bracing?:boolean
}

// Position the wrist first, then solve the elbow in a plane biased away from
// the chest. Match the humeral hinge to the bend plane to retain natural roll.
export function armTarget(r:Rig,side:'R'|'L',target:Vector3,pole:Vector3,hand:Quaternion,gain:number,support:Support={}){
  let {elbowY,weight=1}=support
  const {axial,bracing}=support
  const a='upperarm_'+side,b='forearm_'+side,c='hand_'+side
  const radius='radius_'+side
  const segment=bind[c].clone().sub(bind[radius]).applyQuaternion(r.local[radius]).add(bind[radius]).sub(bind[b])
  const root=r.pos[a],l1=limbLength(a,b),l2=segment.length()
  const e=elbow(root,target,pole,l1,l2)
  if(bracing){
    // At full extension, the radius of the elbow circle is nearly zero.
    // An exact height constraint there would destroy the hinge direction.
    const slack=l1+l2-root.distanceTo(target)
    if(slack<.001)elbowY=undefined
    else if(e.y<.052){elbowY=.052;weight=smooth(.006,.077,slack)}
  }
  if(elbowY!==undefined){
    // The hinge lies on a circle orthogonal to the shoulder-wrist line.
    // Intersect it with the height of the elbow pad while bracing.
    const axis=target.clone().sub(root).normalize()
    const center=root.clone().addScaledVector(axis,axis.dot(e.clone().sub(root)))
    const lateral=axis.clone().cross(Y).normalize()
    const up=lateral.clone().cross(axis).normalize()
    if(up.y>.05){
      const radius=e.distanceTo(center)
      const h=clamp((mix(e.y,elbowY,weight)-center.y)/up.y,-radius,radius)
      const sideOfLine=Math.sign(lateral.dot(pole))||1
      e.copy(center).addScaledVector(up,h)
        .addScaledVector(lateral,sideOfLine*Math.sqrt(Math.max(0,radius*radius-h*h)))
    }
  }
  const u=e.clone().sub(root).normalize(),w=target.clone().sub(e).normalize()
  const hinge=u.clone().cross(w).normalize()
  const shoulder=q().setFromUnitVectors(bind[b].clone().sub(bind[a]).normalize(),u)
  const first=r.axes[ids[b]][0].clone().applyQuaternion(shoulder).projectOnPlane(u).normalize()
  const spin=Math.atan2(first.clone().cross(hinge).dot(u),first.dot(hinge))
  shoulder.premultiply(q().setFromAxisAngle(u,spin))
  // Match the longitudinal roll as well as the elbow-wrist line. Shortest
  // arc alone can twist the skin almost 180 degrees at a flexed wrist.
  const neutral=bind[c].clone().sub(bind[b]).normalize()
  const lower=q().setFromUnitVectors(neutral.clone().applyQuaternion(shoulder),w).multiply(shoulder)
  const local=lower.clone().invert().multiply(hand)
  const axis=r.axes[ids[radius]][2]
  let twist=2*Math.atan2(axis.x*local.x+axis.y*local.y+axis.z*local.z,local.w)/rad
  twist=((twist+810)%360)-90
  const pronation=axial??clamp(twist,-8,165)
  // Near full extension the hinge plane is underdetermined. Let the
  // shoulder turn first when the desired pronation exceeds its limits.
  const remainder=twist-pronation
  const flex=Math.acos(clamp(u.dot(w),-1,1))/rad
  // A bracing arm already has a load-bearing hinge. Rolling that
  // hinge to accommodate the palm would flip it on arm extension.
  const adjust=bracing?0:remainder*(side==='R'?-1:1)*smooth(70,14,flex)
  if(adjust){
    shoulder.premultiply(rot(u,adjust))
    lower.premultiply(rot(w,adjust))
  }
  r.rotate(radius,0,0,mix(r.angles[radius][2],pronation,gain))
  const delta=bind[c].clone().sub(bind[radius]).applyQuaternion(r.local[radius]).add(bind[radius]).sub(bind[b])
  lower.premultiply(q().setFromUnitVectors(delta.normalize().applyQuaternion(lower),w))
  const initial=r.world[a].clone(), distal=r.world[b].clone(), palm=r.world[c].clone()
  r.orient(a,initial.slerp(shoulder,gain))
  r.orient(b,distal.slerp(lower,gain))
  r.update(radius)
  r.orient(c,palm.slerp(hand,gain))
  r.read(a,mix(r.angles[a][0],Math.atan2(u.z,-u.y)/rad,gain),Math.asin(Math.abs(u.x))/rad,spin*gain/rad)
  r.read(b,mix(r.angles[b][0],flex,gain))
}

function palm(finger:Vector3,normal:Vector3){
  const y=finger.normalize().negate(), x=y.clone().cross(normal).normalize()
  return q().setFromRotationMatrix(new Matrix4().makeBasis(x,y,x.clone().cross(y)))
}

const cylinderHold=palm(v(0,0,1),v(1,0,0))
export const forkTip=v(0,.123,.006)

export class Feeding{
  food='';liquid=false;age=0;bitten=false;sinceSwallow=-1;reaching=0
  bites=0;part=1;count=1;serving?:number
  readonly tableTop=v()
  readonly tableFrame=q()
  tableLevel=0
  liftoff=0
  private staged=false
  get tableDrop(){return (1-this.tableLevel)*(tableOrigin.y+.15)}
  readonly prop=v()
  readonly propRotation=q()
  propSize=0;forkSize=0
  private cues=[0,0,0,0,0]
  private emitted=[0,0,0,0,0]
  private tracking=false
  private gaze=v()
  start(food:string,drink=false,stand?:Locomotion){
    this.staged=!!stand
    this.tableLevel=this.liftoff=0
    if(stand){
      this.tableFrame.copy(stand.frame)
      this.tableTop.copy(tableOrigin).applyQuaternion(this.tableFrame).add(stand.origin)
    }
    this.food=food.trim().toLowerCase().replace(/[ -]/g,'_');this.liquid=drink||this.food==='glucose'
    this.part=this.count=1;this.serving=undefined;this.age=stand?-pickupLead:0;this.bitten=false;this.sinceSwallow=-1;this.bites=0
  }
  reset(){
    this.staged=false;this.tableLevel=this.liftoff=0
    this.tracking=false
    this.food='';this.age=this.forkSize=this.propSize=this.reaching=0;this.sinceSwallow=-1
    this.cues.fill(0)
  }
  tick(dt:number,r:Rig,w:Locomotion,state:BodyState,ctx:Ctx,braced=0){
    state.jawOpen=state.swallow=this.propSize=this.forkSize=0
    this.cues.fill(0)
    this.tracking=false
    const eat=!!this.food
    this.reaching=clamp(this.reaching+(state.mode==='reach'?dt:-dt)/.82)
    if(!eat&&!this.reaching)return
    const ph=ctx.services.physio?.state
    // The worker owns chewing, swallow and inter-bite timing. Approach the
    // lip in real time at high simulation speeds and follow its marker if
    // a tick skips past the normal bite time.
    const h=dt*clamp(ph?.timeScale??1,0,4)
    const bolus:Bolus|undefined=ph?.gut?.boluses?.find((b:Bolus)=>b.food===this.food&&
      (b.stage==='mouth'||b.stage==='pharynx')&&(!this.serving||this.serving===b.serving))
    const chewTime=this.liquid?.72:5.8
    if(bolus){
      this.serving=bolus.serving
      this.count=bolus.count??1
      if((bolus.portion??1)>this.part){
        this.part=bolus.portion!
        this.age=(this.liquid?.48:1.3)+bolus.s*chewTime
        this.sinceSwallow=-1
        this.bitten=true
      }
    }
    if(this.sinceSwallow>=0)this.sinceSwallow+=h
    if(!bolus&&this.sinceSwallow>=.8&&this.part<this.count){
      this.part++
      this.bitten=false
      this.age=0
      this.sinceSwallow=-1
    }
    // The cup remains held between sips and travels back to the mouth
    // faster than the initial reach. Solids have a longer recovery.
    const age=this.age+=eat?h:dt
    const repeat=this.part>1,more=this.part<this.count
    const t=repeat&&this.liquid?(age<.48?age*1.3/.48:age+.82):age
    const apple=this.food==='apple'
    const tray=this.staged&&(!repeat||!apple&&!this.liquid)
    // Use a longer preparation for the first bite. Additional forkfuls
    // have the worker's ordinary 1.3 s, so reach for them a little sooner.
    const pickup=t+(repeat?pickupLead*clamp(t/.5):pickupLead)
    const lift=eat?smooth(tray?.50:.44,1.22,t)*smooth(2.16,1.47,t):0
    this.liftoff=lift
    // Give the lift its full travel time even on subsequent forkfuls.
    // The hand can start moving while the support rises beneath it.
    this.tableLevel=tray?smooth(0,.41,repeat?t:pickup)*smooth(1.37,.98,pickup):0
    if(!tray||pickup>=.84||repeat)delete ctx.scene.userData.mealTable
    const hold=apple?Math.max(repeat?smooth(1.22,.44,t):0,smooth(1.44,2.18,t)*(more?1:smooth(6.54,5.83,t))):0
    const carry=this.liquid?Math.max(repeat?smooth(1.18,.26,t):0,
      smooth(1.45,2.13,t)*(more?1:smooth(2.42,2.05,t))):0
    const keep=more&&(apple||this.liquid)
    const reach=eat?(repeat&&(apple||this.liquid)?1:tray?smooth(.08,.544,pickup):smooth(0,.51,t))*(keep?1:apple?smooth(7.25,6.47,t):smooth(2.81,2.23,t)):smooth(0,1,this.reaching)
    if(eat&&t>=1.3&&!this.bitten){
      this.bitten=true
      // Only the first bite needs to release a queued serving. Repeated
      // events on the mouth phase would prematurely trigger the next one.
      if(!repeat&&!bolus)ctx.emit('bite',{food:this.food})
    }
    if(apple)this.bites=((this.part-1)%12)+(t>1.395?1:0)
    const elapsed=t-1.3
    if(eat&&this.sinceSwallow<0&&(bolus?.stage==='pharynx'||(!bolus&&elapsed>=chewTime)))this.sinceSwallow=bolus?.stage==='pharynx'?bolus.s*.8:0
    const swallowAge=bolus?.stage==='pharynx'?bolus.s*.8:this.sinceSwallow
    const swallow=state.swallow=swallowAge>=0?smooth(0,.245,swallowAge)*smooth(.81,.37,swallowAge):0
    const chTime=bolus?.stage==='mouth'?bolus.s*chewTime:elapsed
    const bite=smooth(.91,1.225,t)*smooth(1.47,1.264,t)
    const chew=this.bitten&&eat&&this.sinceSwallow<0&&!this.liquid?smooth(.19,.44,chTime)*smooth(5.8,5.3,chTime):0
    const phase=tau*(1.57*chTime+.064*Math.sin(chTime*3))
    const side=Math.tanh(4*Math.sin(1.63*chTime+.3))
    // Seal after the incisors close. The mandible can move independently
    // inside that seal. The working cheek is fuller early in each mouthful.
    const seal=this.bitten&&eat&&!this.liquid?smooth(.026,.16,chTime)*smooth(.81,.54,swallowAge):0
    const opening=.5-.5*Math.cos(phase)
    const open=state.jawOpen=eat?clamp(bite*(this.liquid?.17:.59)+chew*(.018+.144*opening)):0
    const left=Math.max(0,side)*chew,right=Math.max(0,-side)*chew
    const puff=(.53-.18*opening)*smooth(5.84,2.9,chTime)
    // The face mixer already adds 0.45 of a cheek puff per unit of chew.
    // Leave room for the bolus and avoid doubling the cheek displacement.
    this.cues=[.08*left,.08*right,.14*chew+puff*left,.14*chew+puff*right,seal]
    const lateral=chew*side*Math.sin(phase)
    r.rotate('jaw',open*31,.3*lateral,1.4*lateral)
    r.offset.jaw.set(.0015*lateral,-.0038*open,.009*open*open)
    r.rotate('tongue',-open*13-11*swallow,chew*side*3,3*lateral)
    r.offset.tongue.set(.0018*lateral,.005*open+.006*swallow,-.009*swallow+.002*chew*Math.sin(phase))
    r.offset.larynx.set(0,.016*swallow,.006*swallow)
    r.offset.hyoid.set(0,.004*swallow,.004*swallow)
    const meet=+eat*smooth(.65,1.255,t)*smooth(2.06,1.43,t)
    const pitch=meet*(this.liquid?-8:apple?10:6)
    for(let i=1;i<=7;i++){
      const a=r.angles['C'+i]
      r.rotate('C'+i,a[0]+pitch*.091,a[1],a[2]-.33*meet)
    }
    const down=tray?smooth(0,.41,pickup)*smooth(1.29,.82,pickup):0
    r.rotate('head',r.angles.head[0]+pitch*.61-swallow*2.1+13*down,1.25*meet,-2*reach-11*down)
    if(reach>0||tray&&pickup<.78){
      const g=(repeat&&(apple||this.liquid)?1:tray?smooth(.536,.774,pickup):smooth(.28,.535,t))*(keep?1:apple?smooth(6.89,6.58,t):smooth(2.42,2.13,t))
      const tool=apple?'apple':this.liquid?'cup':'fork'
      const fit=grasps[tool]
      // With the rib spreader engaged, let the elbow extend more and
      // limit protraction at the mobile sternoclavicular articulation.
      // The wrist target, grip and bite position remain the same.
      const excursion=reach*(1-.65*braced)
      r.rotate('clavicle_R',13*excursion,(6+4*lift)*excursion)
      r.rotate('scapula_R',10*excursion,(10+3*lift)*excursion)
      r.rotate('radius_R',0,0,mix(r.angles.radius_R[2],mix(50,21,lift),reach))
      grip(r,'R',mix(.22,eat?.06:.265,reach),reach)
      if(eat)for(const [name,a] of Object.entries(fit.angles)){
        const base=r.angles[name]
        r.rotate(name,mix(base[0],a[0],g),mix(base[1],a[1],g),mix(base[2],a[2],g))
      }
      r.forward()
      const head=r.world.head
      const face=(x:number,y:number,z:number)=>v(x,y,z).sub(bind.head).applyQuaternion(head).add(r.pos.head)
      const gripPoint=v().fromArray(fit.center).multiplyScalar(.001)
      const surface=this.propRotation.copy(w.frame).slerp(head,lift)
      const hand=w.frame.clone().multiply(eat?palm(v(.18,.24,1),v(.76,.86,-.1)):palm(v(.025,-.17,1),v(1,-.05,0)))
      const atMouth=face(0,1.515,.097)
      const start=v(eat?-.208:-.173,eat?1.167:1.18,eat?.464:.543)
      if(this.liquid){
        // Keep the near rim in contact with the lower lip while the cup
        // tilts. The cup's axis in wrist space passes toward the thumb.
        const tilt=smooth(.97,1.34,t)*smooth(1.92,1.46,t)
        surface.multiply(rot(X,-39*tilt))
        atMouth.copy(face(0,1.518,.094)).sub(v(0,.047,-.033).applyQuaternion(surface))
        hand.copy(surface).multiply(rot(Y,22+19*lift+16*carry)).multiply(cylinderHold)
        start.set(-.208,1.167,.464)
      }else if(apple){
        // Register the cap of the fruit to the upper incisal edge. The
        // lower incisors come up beneath it as the open jaw closes.
        const turn=60*(this.part-1-(repeat?smooth(1.16,.06,t):0))
        const lower=(this.part-1)%12>=6
        surface.multiply(rot(Y,74*hold)).multiply(rot(X,49*hold+(lower?46:12)*lift)).multiply(rot(Y,-turn))
        hand.slerp(head.clone().multiply(palm(v(.5173,.8363,.1815),v(.3394,-.0058,-.9406))),lift)
        hand.slerp(w.frame.clone().multiply(palm(v(.26,.61,.74),v(1,-.08,-.24))),hold)
        const close=smooth(1.18,1.385,t)
        atMouth.copy(face(-.003,1.505+.003*close,.125-.008*close))
      }else if(eat){
        surface.multiply(rot(Y,-26*lift)).multiply(rot(X,-72*lift))
        atMouth.sub(forkTip.clone().applyQuaternion(surface))
        hand.copy(surface).multiply(rot(Y,13-34*lift)).multiply(cylinderHold)
        start.set(-.215,1.133,.411)
      }
      if(tray&&t<=1.22){
        // The apple and cup sit flat. The fork is propped on the
        // ceramic rest, with its loaded tines just touching the plate.
        start.copy(tableOrigin)
        if(apple||this.liquid){
          start.add(v(.025,this.liquid?.047:fruitBase,0))
          if(apple){
            const handoff=w.frame.clone().multiply(rot(Y,16)).multiply(rot(X,8)).multiply(rot(Z,-64)).multiply(cylinderHold)
            hand.slerpQuaternions(handoff,hand.clone(),smooth(.06,.72,lift))
          }
        }
        else{
          const flat=rot(Y,-105).multiply(rot(X,-117))
          start.add(plateOrigin).add(v(0,.0184,0)).sub(forkTip.clone().applyQuaternion(flat))
          const laid=w.frame.clone().multiply(flat)
          surface.slerpQuaternions(laid,surface.clone(),smooth(0,.84,lift))
          hand.slerpQuaternions(laid.multiply(rot(Y,21)).multiply(cylinderHold),hand.clone(),smooth(0,.84,lift))
        }
      }
      const center=start.applyQuaternion(w.frame).lerp(atMouth,lift)
      center.addScaledVector(v(-.02,.027,.058).applyQuaternion(w.frame),Math.sin(Math.PI*lift))
      if(carry)center.lerp(v(-.101,1.218+.004*Math.sin(2.4*t),.232).applyQuaternion(w.frame),carry)
      if(hold)center.lerp(v(-.148,1.305+.006*Math.sin(2.4*t),.285).applyQuaternion(w.frame),hold)
      // Lead the hand to the food. Follow the lifted portion until it
      // leaves the useful field of view below the eyes. Limit convergence
      // as the food comes close, then release the gaze after the bite.
      if(eat&&t<1.82){
        const eyes=face(0,1.5907,.064)
        const d=this.gaze.copy(center)
        if(!apple&&!this.liquid)d.add(forkTip.clone().applyQuaternion(surface))
        d.sub(eyes).applyQuaternion(head.clone().invert())
        d.z=Math.max(.31,d.z)
        d.x=clamp(d.x,-.49*d.z,.49*d.z)
        d.y=clamp(d.y,-.49*d.z,.12*d.z)
        d.applyQuaternion(head).add(eyes).add(w.origin)
        this.tracking=true
      }
      const wrist=center.clone().sub(gripPoint.clone().applyQuaternion(hand))
      if(tray){
        // First raise the empty hand on our side of the rim. Advance
        // over the top, then lower between the fingers and opposed thumb.
        const path=smooth(.776,.4,pickup)
        const back=smooth(.548,.351,pickup)
        const splay=(apple?.012:.008)*smooth(.61,.71,pickup)*smooth(.77,.718,pickup)
        const entry=apple||this.liquid?v(-.163*path+.121*back-(apple?.24:.82)*splay,.125*path+(this.liquid?.048:.029)*back,.02*path-.204*back+splay):v(-.15,.14,-.105).multiplyScalar(path)
        wrist.add(entry.applyQuaternion(w.frame))
      }
      const pole=v(-.64,-1,-.1).applyQuaternion(w.frame)
      armTarget(r,'R',wrist,pole,hand,reach)
      if(tray&&reach===1&&lift<.6)armTarget(r,'R',wrist,pole,hand,1)
      this.prop.copy(gripPoint).applyQuaternion(r.world.hand_R).add(r.pos.hand_R)
      if(tray&&pickup<=.78){
        this.prop.copy(center)
        this.prop.y-=this.tableDrop
      }
      const appear=tray||repeat&&(apple||this.liquid)?1:this.liquid?smooth(.04,.40,t):smooth(.245,.496,t)
      this.propSize=eat?appear*(keep?1:this.liquid?smooth(2.32,2.15,t):apple?smooth(6.74,6.49,t):smooth(1.455,1.3,t)):0
      if(eat&&!apple&&!this.liquid)this.forkSize=appear*smooth(2.32,2.15,t)
    }
    if(eat&&!more&&this.sinceSwallow>1.06){
      this.reset()
      if(state.mode==='eat')state.mode='stand'
    }
  }
  publish(ctx:Ctx){
    ctx.scene.userData.mealGaze=this.tracking?this.gaze:undefined
    for(const [i,name] of ['chew_l','chew_r','cheek_puff_l','cheek_puff_r','lips_closed'].entries()){
      const amount=this.cues[i]
      if(Math.abs(amount-this.emitted[i])>.002||(!amount&&this.emitted[i])){
        ctx.cmd({type:'expression',name,amount})
        this.emitted[i]=amount
      }
    }
  }
}
