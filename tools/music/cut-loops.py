import json, numpy as np, librosa, soundfile as sf
SRC="/mnt/user-data/uploads/strata/assets/music"; SR=44100; HOP=512; PHASE=0.034
BANDS={1:("Dawn Meadow",104,40),2:("High Summer",108,40),3:("Dust Season",114,44),
 4:("Autumn Squall",118,44),5:("Thunderhead",124,48),6:("Above the Storm",120,44),
 7:("First Frost",128,48),8:("Blizzard",134,52),9:("Stratosphere",140,52),
 10:("Aurora",148,56),11:("Starfield",96,36)}
def feats(y): return np.log1p(librosa.feature.melspectrogram(y=y,sr=SR,n_fft=2048,hop_length=HOP,n_mels=64)*100)
def novelty(F, t, beat):
    """How abrupt the change at time t is: mean spectrum of the half-beat after minus the beat before."""
    i=int(t*SR/HOP); w=max(2,int(beat*SR/HOP))
    if i-w<0 or i+w//2>F.shape[1]: return np.nan
    return float(np.mean(np.abs(F[:,i:i+w//2].mean(1)-F[:,i-w:i].mean(1))))
def seam_cost(F,p,q,beat):
    a0=int((p-beat*4)*SR/HOP); a1=int((p+beat*8)*SR/HOP); b0=int((q-beat*4)*SR/HOP); n=a1-a0
    if a0<0 or b0<0 or a1>F.shape[1] or b0+n>F.shape[1]: return np.inf
    return float(np.mean(np.abs(F[:,a0:a1]-F[:,b0:b0+n])))
def blend(x,tail,dst,n):
    w=np.sin(np.linspace(0,np.pi/2,n))**2
    return x[:,tail:tail+n]*(1-w)+x[:,dst:dst+n]*w
def usable(rdb,t0,t1): return np.all(rdb[int(t0*2):int(np.ceil(t1*2))]>-40)
rep={}
for b,(name,bpm,bars) in BANDS.items():
    x,_=librosa.load(f"{SRC}/band_{b}.mp3",sr=SR,mono=False); mono=x.mean(0); F=feats(mono)
    rdb=20*np.log10(librosa.feature.rms(y=mono,frame_length=SR//2,hop_length=SR//2,center=False)[0]+1e-9)
    beat=60/bpm; bar=4*beat; L=bars*bar; XF=beat; dur=x.shape[1]/SR; nx=int(round(XF*SR))
    barlines=PHASE+np.arange(1,int(dur/bar))*bar
    nat=np.array([novelty(F,t,beat) for t in barlines if 2<t<dur-4 and usable(rdb,t-1,t+1)]); nat=nat[np.isfinite(nat)]
    phr=PHASE+np.arange(0,int(dur/bar))[::4]*bar   # 4-bar phrase starts
    best=None
    if b!=5:
        for s in list(phr)+[None]:
            if s is None: break
            e=s+L
            if e+XF+bar*2>dur or not usable(rdb,s,e+XF): continue
            i=int(round(s*SR)); n=int(round(L*SR))
            loop=x[:,i:i+n].copy(); loop[:,:nx]=blend(x,i+n,i,nx)
            Fl=feats(np.concatenate([loop,loop],1).mean(0)); nv=novelty(Fl,n/SR,beat)
            c=seam_cost(F,e,s,beat); score=nv
            if best is None or score<best[0]: best=(score,s,c,loop)
        nv,s,c,loop=best; info=dict(start=round(float(s),3))
    else:
        for s_a in phr:
            for a in range(28,41,4):
                ea=s_a+a*bar
                if ea+XF>76.5: continue
                for s_b in PHASE+np.arange(0,int(dur/bar))*bar:
                    if s_b<85.3: continue
                    eb=s_b+(bars-a)*bar
                    if eb+XF+bar*2>117 or not usable(rdb,s_b,eb+XF): continue
                    ia=int(round(s_a*SR)); na=int(round(a*bar*SR)); ib=int(round(s_b*SR)); nb=int(round(L*SR))-na
                    A=x[:,ia:ia+na].copy(); B=x[:,ib:ib+nb].copy()
                    B[:,:nx]=blend(x,ia+na,ib,nx); A[:,:nx]=blend(x,ib+nb,ia,nx)
                    loop=np.concatenate([A,B],1)
                    Fl=feats(np.concatenate([loop,loop],1).mean(0))
                    nv=max(novelty(Fl,na/SR,beat),novelty(Fl,loop.shape[1]/SR,beat))
                    if best is None or nv<best[0]: best=(nv,s_a,a,s_b,loop)
        nv,s_a,a,s_b,loop=best; info=dict(start=round(float(s_a),3),bars_first=a,second_start=round(float(s_b),3))
    pct=float((nat<nv).mean()*100)
    info.update(name=name,bpm=bpm,bars=bars,seconds=round(loop.shape[1]/SR,3),samples=int(loop.shape[1]),
        seam_novelty=round(nv,3),natural_barline_median=round(float(np.median(nat)),3),natural_barline_p90=round(float(np.percentile(nat,90)),3),
        seam_vs_own_barlines_pct=round(pct))
    sf.write(f"raw_loop_{b:02d}.wav",loop.T,SR,subtype="FLOAT"); rep[b]=info; print(b,info,flush=True)
json.dump(rep,open("cut_report.json","w"),indent=1)
