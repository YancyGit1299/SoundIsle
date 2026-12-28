class SpeechGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cut = 0; this.level = 1; this.amplitude = 0;
    this.energy=0; this.hold=0; this.nextReport=0; this.peak=0;
    this.attack=1-Math.exp(-1/(0.002*sampleRate));
    this.release=1-Math.exp(-1/(0.035*sampleRate));
    this.smooth=1-Math.exp(-1/(0.005*sampleRate));
    this.port.onmessage=({data})=>{
      this.level=data.volume/100;
      this.cut=data.threshold<=-65?0:Math.pow(10,data.threshold/10);
    };
  }
  process(inputs,outputs) {
    const input=inputs[0]?.[0], out=outputs[0]?.[0];
    if(!out||!input)return true;
    for(let i=0;i<out.length;i++){
      const x=input[i]*this.level;
      this.energy += (x*x-this.energy)*this.smooth;
      if(this.energy>=this.cut)this.hold=sampleRate*.25;
      else if(this.hold>0)this.hold--;
      let target=this.hold>0?1:0;
      this.amplitude+=(target-this.amplitude)*(target?this.attack:this.release);
      let val=x*this.amplitude;
      if(Math.abs(val)>.85)val=Math.sign(val)*(.85+.15*Math.tanh((Math.abs(val)-.85)/.15));
      out[i]=val;
      this.peak=Math.max(this.peak,this.energy);
    }
    if(currentFrame>=this.nextReport){
      this.port.postMessage({db:Math.max(-90,Math.round(10*Math.log10(this.peak+1e-10))),open:this.hold>0});
      this.peak=0;this.nextReport=currentFrame+sampleRate*.09;
    }
    return true;
  }
}
registerProcessor("speech-gate",SpeechGate);
