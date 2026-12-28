// Rebuild from the project root with
// clang --target=wasm32 -O3 -msimd128 -mbulk-memory -ffast-math -nostdlib -Wl,--no-entry -Wl,--export=__heap_base -o public/assets/motion/fibres.wasm src/body/fibres.c
//
// A single closed muscle may have parts in two render chunks. Compute its
// volume after hypothetical linear blend skinning of the canonical triangles.
// Express the compensating transverse motion in each vertex's local frame.
// The renderer still uses the original joint weights and the shared skeleton.
#include <wasm_simd128.h>
typedef float V __attribute__((vector_size(16)));
typedef unsigned int U;
typedef unsigned short Bone;
typedef struct {V x,y,z,t;} Matrix;
typedef struct {V p,ix,iy,iz;} Sample;
typedef struct {V center,axis;double volume;U *pairs;U pairCount;} Reference;
#define EXPOSE(name) __attribute__((export_name(#name)))
static inline float dot(V a,V b){
  V q=a*b;
  return q[0]+q[1]+q[2];
}
static inline V cross(V a,V b){
  V c=a*__builtin_shufflevector(b,b,1,2,0,3)-b*__builtin_shufflevector(a,a,1,2,0,3);
  return __builtin_shufflevector(c,c,1,2,0,3);
}
static inline V normalize(V a){
  float d=dot(a,a);
  return d>1e-28f?a*(1.f/__builtin_sqrtf(d)):(V){0,1,0,0};
}
static inline V point(const float *p,U i){
  return (V){p[3*i],p[3*i+1],p[3*i+2],0};
}
static inline float fade(float x){
  if(x<=0.f)return 0.f;
  if(x>=1.f)return 1.f;
  return x*x*(3.f-2.f*x);
}
static inline void put(float *p,U i,V x){
  p[3*i]=x[0];p[3*i+1]=x[1];p[3*i+2]=x[2];
}
static double volume(const V *s,const U *tri,U n,V center){
  // Keep the three scalar triple products in separate SIMD lanes.
  // Sum short blocks in float, then accumulate the blocks in double.
  double sum=0;
  for(U j=0;j<n;){
    U stop=j+192;
    if(stop>n)stop=n;
    V acc={0};
    for(;j<stop;j+=3){
      V a=s[tri[j]]-center,b=s[tri[j+1]]-center,c=s[tri[j+2]]-center;
      acc+=a*cross(b,c);
    }
    sum+=(double)acc[0]+(double)acc[1]+(double)acc[2];
  }
  return sum;
}
EXPOSE(prepare)
void prepare(Reference *r,const U *indices,U count,const U *tri,U nt,const float *pos,V *s,float *mobility,U shoulder){
  V center={0,0,0,0};
  for(U j=0;j<count;j++){
    U i=indices[j];
    s[i]=point(pos,i);
    center+=s[i];
  }
  r->center=center=center*(1.f/count);
  V x={0},y={0},z={0};
  for(U j=0;j<count;j++){
    V d=s[indices[j]]-center;
    x+=d*d[0];y+=d*d[1];z+=d*d[2];
  }
  V axis={x[0],y[1],z[2],0};
  for(int k=0;k<12;k++)axis=normalize(x*axis[0]+y*axis[1]+z*axis[2]);
  r->axis=axis;
  r->volume=volume(s,tri,nt,center);
  r->pairCount=0;
  float lo=-1e-6f,hi=1e-6f;
  for(U j=0;j<count;j++){
    float t=dot(s[indices[j]]-center,axis);
    if(t<lo)lo=t;
    if(t>hi)hi=t;
  }
  // Taper toward the origin and insertion. Tiny muscles have little
  // available belly volume so relax the endpoint constraint there.
  float anchor=fade((hi-lo-.028f)/.082f);
  float total=0;
  for(U j=0;j<count;j++){
    U i=indices[j];
    float t=dot(s[i]-center,axis);
    float u=t>0?t/hi:t/lo;
    // Allow a fan at the shoulder to thicken towards its deep face.
    // As the arm rises, skin clearance on the lateral cap decreases.
    float clear=shoulder ? .015f+.985f*fade((mobility[i]-.012f)/.006f):fade((mobility[i]-.0004f)/.010f);
    mobility[i]=(1.f-anchor*fade((u-.52f)/.43f))*clear;
    total+=mobility[i];
  }
  // For structures located wholly at the surface redistribute the limited
  // motion across the available vertices instead of amplifying one vertex.
  if(!shoulder&&total<count*.17f){
    for(U j=0;j<count;j++)mobility[indices[j]]=.24f+.76f*mobility[indices[j]];
  }
}
// Material boundaries duplicate a vertex in the red and tendinous parts of
// one closed surface. A weight fit can act on only one of the two chunks.
// Reconnect exact duplicates in posed space, retaining their original palette
// blends for the inverse step. Scratch is reused for each individual muscle.
static inline U bits(float x){union {float f;U u;} b={.f=x};return x==0.f?0:b.u;}
EXPOSE(stitch)
void stitch(Reference *r,const U *indices,U count,const float *rest,U *table,U *pairs,float *mobility){
  U size=2;
  while(size<count*2)size*=2;
  for(U j=0;j<size;j++)table[j]=0;
  r->pairs=pairs;
  for(U j=0;j<count;j++){
    U i=indices[j];
    V p=point(rest,i);
    U key=bits(p[0])*73856093u^bits(p[1])*19349663u^bits(p[2])*83492791u;
    U h=(key^(key>>16))&(size-1);
    while(table[h]){
      U k=table[h]-1,first=indices[k];
      V q=point(rest,first);
      if(p[0]==q[0]&&p[1]==q[1]&&p[2]==q[2]){
        pairs[r->pairCount++]=j;
        pairs[r->pairCount++]=k;
        mobility[i]=mobility[first];
        break;
      }
      h=(h+1)&(size-1);
    }
    if(!table[h])table[h]=j+1;
  }
}
EXPOSE(deform)
float deform(const Reference *r,const U *indices,U count,const U *tri,U nt,
  const float *rest,const float *restNormal,const Bone *joints,const float *weights,
  // Keep the triangle working set contiguous. The inverse frame and
  // pre-projection sample are accessed sequentially in local vertex order.
  const Matrix *palette,Sample *unwarped,float *pos,float *normal,V *s,float *mobility,V *radialOffset,float length,U mode,const float *arm){
  int shoulder=mode==2,thicknessOnly=mode==1,singular=0;
  V center=r->center,axis=r->axis,mean={0},direction={0};
  float radius=1.f/__builtin_sqrtf(length);
  for(U j=0;j<count;j++){
    U i=indices[j];
    const float *w=weights+i*4;
    const Bone *ind=joints+i*4;
    Matrix m=palette[ind[0]];
    if(w[0]<.99999f){
      m.x*=w[0];m.y*=w[0];m.z*=w[0];m.t*=w[0];
      for(int k=1;k<4;k++)if(w[k]>0.f){
        Matrix t=palette[ind[k]];
        m.x+=t.x*w[k];m.y+=t.y*w[k];m.z+=t.z*w[k];m.t+=t.t*w[k];
      }
    }
    V d=point(rest,i)-center;
    float along=dot(d,axis);
    V p=center+d+(d*(radius-1.f)+axis*(along*(length-radius)))*mobility[i];
    put(pos,i,p);
    V world=m.t+m.x*p[0]+m.y*p[1]+m.z*p[2];
    unwarped[j].p=world;
    if(arm){
      U upper=(U)arm[3];
      float load=0.f;
      for(int k=0;k<4;k++)if(ind[k]==upper)load+=w[k];
      V h={arm[4],arm[5],arm[6],0.f};
      V o=p-(V){arm[0],arm[1],arm[2],0.f};
      const Matrix *a=palette+upper;
      if(!arm[11]){
        // Untwist the shoulder cap. Interpolate a unit quaternion down
        // the shaft while the inverse keeps the renderer's full twist.
        float fraction=1.f-fade((dot(o,h)/arm[7]-.1f)/.7f);
        float u=fraction*arm[8],v=1.f+fraction*(arm[9]-1.f);
        V tang=cross(h,o);
        V d=(tang*v+cross(h,tang)*u)*(2.f*u/(u*u+v*v+1.e-12f));
        world+=(a->x*d[0]+a->y*d[1]+a->z*d[2])*load;
      }
      V axisPoint=(V){arm[0],arm[1],arm[2],0}+h*dot(o,h);
      V joint=a->x*axisPoint[0]+a->y*axisPoint[1]+a->z*axisPoint[2]+a->t;
      float distal=dot(o,h)/arm[7];
      // In forward flexion, keep the distal sleeve close to the shaft
      // as it slides under the skin. The proximal attachment slides less.
      float pin=arm[10]*fade((distal-.08f)/.22f)*fade((.66f-distal)/.15f);
      float pull=arm[11]?arm[10]*.51f*fade((load-.19f)/.67f):.035f*arm[10]+.115f*pin;
      world+=(joint-world)*pull;
      if(arm[11]){
        // The pectoral fan wraps behind the axillary fold, while the
        // tendon turns out to meet the raised humerus. The band uses
        // neutral Z-Anatomy coordinates. Apply the displacement along
        // moving thoracic axes and re-solve the whole head's volume.
        float band=fade((__builtin_fabsf(p[0])-.076f)/.037f)*fade((p[1]-1.207f)/.06f)*fade((1.44f-p[1])/.035f);
        float wrap=fade((.80f-load)/.36f)*arm[10]*band*fade((p[2]-.002f)/.034f);
        const Matrix *trunk=palette+(U)arm[12];
        float height=arm[11]-1.f;
        float axilla=fade((load-.32f)/.23f)*arm[10]*height*band;
        world+=((trunk->z+trunk->x*(arm[0]>0.f?.55f:-.55f))*.004f-trunk->y*.0068f)*(axilla*fade((height-.35f)/.50f));
        world-=(trunk->z+trunk->x*(arm[0]>0?.18f:-.18f))*(wrap*(.0256f*height+.0018f*fade((load-.2f)/.25f)*(1.f-height)));
      }
    }
    s[i]=world;
    mean+=world;
    direction+=world*along;
    V i0=cross(m.y,m.z);
    float det=dot(i0,m.x);
    float inv=__builtin_fabsf(det)>.012f?1.f/det:0;
    if(inv==0.f)singular=1;
    unwarped[j].ix=i0*inv;unwarped[j].iy=cross(m.z,m.x)*inv;unwarped[j].iz=cross(m.x,m.y)*inv;
  }
  for(U j=0;j<r->pairCount;j+=2){
    U i=indices[r->pairs[j]],first=indices[r->pairs[j+1]];
    s[i]=s[first];
  }
  mean*=1.f/count;
  V a=normalize(direction);
  double current=volume(s,tri,nt,mean);
  // A thin fan crossing the axilla can fold through itself for extreme
  // shoulder rotations. Blend such a singular field toward its average
  // orthonormal frame before attempting a transverse volume projection.
  double ratio=r->volume!=0.?current/r->volume:1.;
  int unfold=ratio<(shoulder ? .17 : .55);
  if(unfold){
    V x={0},y={0};
    for(U j=0;j<count;j++){
      U i=indices[j];
      for(int k=0;k<4;k++){
        float w=weights[i*4+k];
        const Matrix *m=palette+joints[i*4+k];
        x+=m->x*w;y+=m->y*w;
      }
    }
    x=normalize(x);
    V z=normalize(cross(x,y));
    y=cross(z,x);
    float t=shoulder?fade((.17f-(float)ratio)/.16f):fade((.55f-(float)ratio)/.33f);
    t=t*t*(3.f-2.f*t);
    a=normalize(a*(1.f-t)+(x*axis[0]+y*axis[1]+z*axis[2])*t);
    for(U j=0;j<count;j++){
      U i=indices[j];
      V d=point(pos,i)-center;
      V goal=mean+x*d[0]+y*d[1]+z*d[2];
      s[i]+=(goal-s[i])*t;
    }
    current=volume(s,tri,nt,mean);
  }
  // Solve one scalar transverse dilation for the mobile part of the
  // surface. Secant refinement accounts for the non-uniform insertion taper.
  // A superficial pectoral head can only expand inward, but when it
  // is being stretched by a backswing its outer face can also recede.
  // Relax the skin contact constraint only during compression.
  float recede=arm&&arm[11]&&r->volume!=0.? .70f*(1.f-arm[10])*fade(((float)(current/r->volume)-1.f)/.16f):0.f;
  float step=0;
  if(current*r->volume>1.e-23 && __builtin_fabs(current/r->volume-1.)>.00005){
    for(U j=0;j<count;j++){
      U i=indices[j];
      if(shoulder){
        // Transverse PCA scaling balloons the broad deltoid over the
        // acromion. Apply pressure along each posed normal instead,
        // tapering it on longitudinal facets and near superficial skin.
        V n=point(restNormal,i);
        float cap=1.f-.93f*fade((__builtin_fabsf(n[1])-.17f)/.31f);
        if(arm&&arm[11]){
          float load=0;
          for(int k=0;k<4;k++)if(joints[4*i+k]==(U)arm[3])load+=weights[4*i+k];
          cap*=1.f-.91f*fade((load-.15f)/.50f);
        }else if(arm){
          V h={arm[4],arm[5],arm[6],0.f};
          V o=point(rest,i)-(V){arm[0],arm[1],arm[2],0.f};
          // Taper pressure on the inner aspect of the cap next to the
          // humeral head as the arm comes forwards.
          float deep=fade((-(arm[0]>0.f?n[0]:-n[0])-.34f)/.3f);
          cap*=1.f-(.31f+.65f*deep)*arm[10]*fade((.24f-dot(o,h)/arm[7])/.116f);
        }
        V normalWorld=unwarped[j].ix*n[0]+unwarped[j].iy*n[1]+unwarped[j].iz*n[2];
        radialOffset[j]=normalize(normalWorld)*(.031f*(mobility[i]+(1.f-mobility[i])*recede)*cap);
      }else if(thicknessOnly){
        // A taenia is a long ribbon wrapped around the colon. Adjust the
        // local sheet thickness without scaling the entire intestinal loop.
        V n=point(restNormal,i);
        radialOffset[j]=normalize(unwarped[j].ix*n[0]+unwarped[j].iy*n[1]+unwarped[j].iz*n[2])*.0012f;
      }else{
        V d=s[i]-mean;
        radialOffset[j]=(d-a*dot(d,a))*mobility[i];
      }
    }
    if(shoulder){
      // The divided red and tendinous surfaces can have different normals.
      for(U j=0;j<r->pairCount;j+=2)radialOffset[r->pairs[j]]=radialOffset[r->pairs[j+1]];
    }
    float next=__builtin_sqrtf((float)(r->volume/current))-1.f;
    for(int k=0;k<(shoulder?6:4);k++){
      if(next<-.58f)next=-.58f;
      if(next>1.18f)next=1.18f;
      float delta=next-step;
      if(__builtin_fabsf(delta)<.00001f)break;
      for(U j=0;j<count;j++)s[indices[j]]+=radialOffset[j]*delta;
      double previous=current;
      current=volume(s,tri,nt,mean);
      step=next;
      if(__builtin_fabs(current/r->volume-1.)<.0005 || __builtin_fabs(current-previous)<1.e-19)break;
      next+=delta*(float)((r->volume-current)/(current-previous));
    }
  }
  if(singular){
    // Blends of nearly opposite twists have no stable inverse. The
    // renderer will leave those vertices at their pre-projection positions.
    for(U j=0;j<count;j++)if(dot(unwarped[j].ix,unwarped[j].ix)==0.f)s[indices[j]]=unwarped[j].p;
    current=volume(s,tri,nt,mean);
  }
  // Under strong flexion a muscle spanning several joint axes can
  // remain far from its rest volume after radial dilation saturates.
  // Use the gradient of six times the signed volume on the actual
  // deformed triangles. For a closed fan the adjacent cross terms cancel.
  // Join material duplicates before taking a step along the posed normal.
  if(mode!=1 && r->volume!=0. && __builtin_fabs(current-r->volume)>.001*__builtin_fabs(r->volume)){
    V *gradient=radialOffset;
    for(int k=0;k<7;k++){
      for(U j=0;j<count;j++)gradient[indices[j]]=(V){0};
      for(U t=0;t<nt;t+=3){
        U x=tri[t],y=tri[t+1],z=tri[t+2];
        V n=cross(s[y]-s[x],s[z]-s[x]);
        gradient[x]+=n;gradient[y]+=n;gradient[z]+=n;
      }
      for(U j=0;j<r->pairCount;j+=2){
        U i=indices[r->pairs[j]],first=indices[r->pairs[j+1]];
        gradient[first]+=gradient[i];gradient[i]=(V){0};
      }
      float denom=0.f;
      for(U j=0;j<count;j++){
        U i=indices[j];
        V n=gradient[i];
        float mag=__builtin_sqrtf(dot(n,n));
        float weight=.045f+.955f*mobility[i];
        if(singular&&dot(unwarped[j].ix,unwarped[j].ix)==0.f)weight=0.f;
        denom+=mag*weight;
        gradient[i]=n*(weight/(mag+1.e-14f));
      }
      if(denom<1.e-14f)break;
      float pressure=(float)(r->volume-current)/denom;
      if(pressure>.003f)pressure=.003f;
      if(pressure<-.003f)pressure=-.003f;
      for(U j=0;j<count;j++){
        U i=indices[j];
        s[i]+=gradient[i]*pressure;
      }
      for(U j=0;j<r->pairCount;j+=2)s[indices[r->pairs[j]]]=s[indices[r->pairs[j+1]]];
      current=volume(s,tri,nt,mean);
      if(__builtin_fabs(current-r->volume)<.0004*__builtin_fabs(r->volume))break;
    }
  }
  float scale=1.f+step;
  float radial=thicknessOnly?1.f:shoulder?radius:radius*scale;
  for(U j=0;j<count;j++){
    U i=indices[j];
    V delta=s[i]-unwarped[j].p;
    V p=point(pos,i)+(V){dot(delta,unwarped[j].ix),dot(delta,unwarped[j].iy),dot(delta,unwarped[j].iz),0};
    put(pos,i,p);
    V n=point(restNormal,i);
    put(normal,i,normalize(n+axis*(dot(n,axis)*(radial/length-1.f)*mobility[i])));
  }
  return scale;
}

// Accept a previous projection only if transforming its actual triangles
// preserves both signed volume and every shared tendon insertion.
EXPOSE(valid)
int valid(const Reference *r,const U *indices,U count,const U *tri,U nt,
  const Bone *joints,const float *weights,const Matrix *palette,const float *pos,V *world){
  V mean={0};
  for(U j=0;j<count;j++){
    U i=indices[j];
    V p=point(pos,i),out={0};
    for(int k=0;k<4;k++){
      float w=weights[i*4+k];
      if(!w)continue;
      const Matrix *m=palette+joints[i*4+k];
      out+=(m->t+m->x*p[0]+m->y*p[1]+m->z*p[2])*w;
    }
    world[i]=out;mean+=out;
  }
  mean*=1.f/count;
  for(U j=0;j<r->pairCount;j+=2){
    V delta=world[indices[r->pairs[j]]]-world[indices[r->pairs[j+1]]];
    if(dot(delta,delta)>4.e-8f)return 0;
  }
  const double sum=volume(world,tri,nt,mean);
  return __builtin_fabs(sum-r->volume)<.006*__builtin_fabs(r->volume);
}
