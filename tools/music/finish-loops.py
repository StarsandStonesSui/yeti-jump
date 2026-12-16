import json, subprocess, numpy as np, soundfile as sf, pyloudnorm as pyln, librosa
SR=44100; PAD=0.5
rep=json.load(open("cut_report.json"))
TARGET={b:-17.0+0.2*(b-1) for b in range(1,11)}; TARGET[11]=-16.0   # gentle lift up the climb
CEIL=10**(-1.5/20)
meter=pyln.Meter(SR)
out={}
for k,info in rep.items():
    b=int(k); y,_=sf.read(f"raw_loop_{b:02d}.wav",always_2d=True); y=y.T
    L=y.shape[1]
    # measure on three copies so the seam is measured as it will be heard
    lufs=meter.integrated_loudness(np.concatenate([y,y,y],1).T)
    g=10**((TARGET[b]-lufs)/20); y=y*g
    # circular soft limiter on 4x-oversampled peaks: process 3 copies, keep the middle
    tri=np.concatenate([y,y,y],1)
    up=librosa.resample(tri,orig_sr=SR,target_sr=SR*4,res_type="soxr_hq")
    env=np.abs(up).max(0)
    gain=np.minimum(1,CEIL/np.maximum(env,1e-9))
    # smooth gain: 5 ms attack (look-ahead by min filter), 80 ms release
    from scipy.ndimage import minimum_filter1d
    gain=minimum_filter1d(gain,size=int(SR*4*0.005))
    a=np.exp(-1/(SR*4*0.08)); sm=np.empty_like(gain); s=1.0
    for i in range(len(gain)):  # one-pole release
        s=gain[i] if gain[i]<s else a*s+(1-a)*gain[i]; sm[i]=s
    sm=sm[::4][:tri.shape[1]]
    tri=tri*sm; y=tri[:,L:2*L]
    reduced=float(20*np.log10(sm.min()))
    # pad with the loop's own tail and head so any decoder offset stays inside the loop
    p=int(PAD*SR); padded=np.concatenate([y[:,-p:],y,y[:,:p]],1)
    wav=f"pad_{b:02d}.wav"; sf.write(wav,padded.T,SR,subtype="PCM_24")
    mp3=f"band_{b:02d}.mp3"
    subprocess.run(["ffmpeg","-v","error","-y","-i",wav,"-c:a","libmp3lame","-b:a","160k","-ar","44100",mp3],check=True)
    # verify: decode, find the content offset, check the seam continues the loop
    d,_=librosa.load(mp3,sr=SR,mono=False)
    ref=padded.mean(0)[:SR*3]; dec=d.mean(0)[:SR*3+4000]
    cc=np.correlate(dec[:SR*3+2000],ref[:SR*2],'valid'); off=int(np.argmax(cc))
    pre=PAD*SR+off
    i0=int(pre)+L-int(0.25*SR); i1=int(pre)+L+int(0.25*SR)
    across=d.mean(0)[i0:i1]; head=np.concatenate([y.mean(0)[-int(0.25*SR):],y.mean(0)[:int(0.25*SR)]])
    corr=float(np.corrcoef(across,head)[0,1])
    final_lufs=meter.integrated_loudness(np.concatenate([y,y],1).T)
    tp=float(20*np.log10(np.abs(librosa.resample(y,orig_sr=SR,target_sr=SR*4,res_type="soxr_hq")).max()))
    out[b]=dict(file=mp3,name=info["name"],bpm=info["bpm"],bars=info["bars"],
        loopStart=PAD,loopEnd=round(PAD+L/SR,6),loopSeconds=round(L/SR,6),loopSamples=L,sampleRate=SR,
        lufs=round(final_lufs,1),truePeakDb=round(tp,2),limiterMaxReductionDb=round(reduced,2),
        sourceFile=f"assets/music/band_{b}.mp3",sourceStart=info["start"],
        **({"splice":{"firstBars":info["bars_first"],"secondStart":info["second_start"]}} if "bars_first" in info else {}),
        seamVsOwnBarlinesPercentile=info["seam_vs_own_barlines_pct"],decoderOffsetSamples=off,seamCorrelationAfterEncode=round(corr,4),
        bytes=int(__import__("os").path.getsize(mp3)))
    print(b,{k:out[b][k] for k in ("loopSeconds","lufs","truePeakDb","limiterMaxReductionDb","decoderOffsetSamples","seamCorrelationAfterEncode","bytes")},flush=True)
json.dump(out,open("loops.json","w"),indent=2)
