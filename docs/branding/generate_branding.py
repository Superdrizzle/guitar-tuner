from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, math
ROOT=os.path.expanduser("~/workspace/guitar-tuner-repo")
SRC=os.path.expanduser("~/workspace/guitar-tuner-icon/media-generation-guitar-tuner-pick-2-0-4389cee7-34ac-4138-ad82-3f180510d84f.webp")
icon=Image.open(SRC).convert("RGB")
# center square crop
w,h=icon.size; s=min(w,h); icon=icon.crop(((w-s)//2,(h-s)//2,(w+s)//2,(h+s)//2))
def save(im,path):
    os.makedirs(os.path.dirname(path),exist_ok=True); im.save(path); print(path,im.size)
# launcher densities
for name,sz in [("mdpi",48),("hdpi",72),("xhdpi",96),("xxhdpi",144),("xxxhdpi",192)]:
    im=icon.resize((sz,sz),Image.LANCZOS)
    save(im,f"{ROOT}/app/src/main/res/mipmap-{name}/ic_launcher.png")
    mask=Image.new("L",(sz*4,sz*4),0); ImageDraw.Draw(mask).ellipse([0,0,sz*4,sz*4],fill=255)
    mask=mask.resize((sz,sz),Image.LANCZOS)
    rnd=Image.new("RGBA",(sz,sz),(0,0,0,0)); rnd.paste(im,(0,0)); rnd.putalpha(mask)
    save(rnd,f"{ROOT}/app/src/main/res/mipmap-{name}/ic_launcher_round.png")
# adaptive foreground: icon inset in safe zone on transparent
fg=Image.new("RGBA",(432,432),(0,0,0,0))
inner=icon.resize((300,300),Image.LANCZOS)
m=Image.new("L",(1200,1200),0); ImageDraw.Draw(m).rounded_rectangle([0,0,1200,1200],radius=260,fill=255)
m=m.resize((300,300),Image.LANCZOS)
fg.paste(inner,(66,66),m)
save(fg,f"{ROOT}/app/src/main/res/drawable-nodpi/ic_launcher_foreground_pick.png")
# docs icons
save(icon.resize((512,512),Image.LANCZOS),f"{ROOT}/docs/icon.png")
save(icon.resize((512,512),Image.LANCZOS),f"{ROOT}/docs/icon-512.png")
save(icon.resize((1024,1024),Image.LANCZOS),f"{ROOT}/docs/branding/logo.png")
save(icon.resize((512,512),Image.LANCZOS),f"{ROOT}/docs/branding/icon-512.png")

B="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
R="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
def font(p,s): return ImageFont.truetype(p,s)
def gradient(W,H,top,bottom):
    im=Image.new("RGB",(W,H))
    d=ImageDraw.Draw(im)
    for y in range(H):
        t=y/H; d.line([(0,y),(W,y)],fill=tuple(int(top[i]+(bottom[i]-top[i])*t) for i in range(3)))
    # glass diagonal sheen
    sheen=Image.new("RGBA",(W,H),(0,0,0,0)); sd=ImageDraw.Draw(sheen)
    sd.polygon([(W*0.45,0),(W,0),(W,H*0.35),(W*0.2,H)],fill=(255,255,255,36))
    return Image.alpha_composite(im.convert("RGBA"),sheen)
def wave(d,x0,x1,y,amp=26,color=(0,190,225),width=7):
    pts=[]
    for x in range(int(x0),int(x1)):
        t=(x-x0)/(x1-x0)
        env=math.sin(math.pi*min(max((t-0.15)/0.7,0),1))**1.5
        pts.append((x,y-amp*env*math.sin(t*math.pi*6)))
    d.line(pts,fill=color,width=width,joint="curve")
def banner(W,H,path):
    im=gradient(W,H,(246,248,249),(205,213,216)); d=ImageDraw.Draw(im)
    isz=int(H*0.78); ic=icon.resize((isz,isz),Image.LANCZOS)
    m=Image.new("L",(isz*4,isz*4),0); ImageDraw.Draw(m).rounded_rectangle([0,0,isz*4,isz*4],radius=int(isz*0.9),fill=255)
    m=m.resize((isz,isz),Image.LANCZOS)
    im.paste(ic,(int(W*0.045),int(H*0.11)),m)
    tx=int(W*0.045)+isz+int(W*0.04)
    d.text((tx,int(H*0.16)),"Guitar Tuner",font=font(B,int(min(H*0.17,W*0.068))),fill=(18,20,22))
    wave(d,tx+4,W-int(W*0.05),int(H*0.47),amp=int(H*0.045),width=max(4,int(H*0.011)))
    d.text((tx,int(H*0.55)),"Plug in. Tune up. Play loud.",font=font(B,int(min(H*0.082,W*0.033))),fill=(10,120,150))
    d.text((tx,int(H*0.70)),"Tuner · recorder · pedalboard for Android",font=font(R,int(min(H*0.058,W*0.024))),fill=(70,78,84))
    save(im.convert("RGB"),path)
banner(1600,640,f"{ROOT}/docs/branding/banner.png")
banner(1280,640,f"{ROOT}/docs/branding/social-banner.png")
# brand board
W,H=1600,1000; im=gradient(W,H,(246,248,249),(205,213,216)); d=ImageDraw.Draw(im)
d.text((80,60),"Guitar Tuner — Branding",font=font(B,64),fill=(18,20,22))
d.text((80,145),"Plug in. Tune up. Play loud.",font=font(B,38),fill=(10,120,150))
ic=icon.resize((460,460),Image.LANCZOS)
mm=Image.new("L",(1840,1840),0); ImageDraw.Draw(mm).rounded_rectangle([0,0,1840,1840],radius=400,fill=255); mm=mm.resize((460,460),Image.LANCZOS)
im.paste(ic,(80,240),mm)
sw=[("Pick Black","#121416",(18,20,22)),("Cyan Wave","#00BEDD",(0,190,221)),("Grey Glass","#E6EBEC",(230,235,236)),("Slate Text","#464E54",(70,78,84))]
x=640
for name,hexv,c in sw:
    d.rounded_rectangle([x,250,x+180,430],radius=24,fill=c,outline=(150,160,165),width=3)
    d.text((x,450),name,font=font(B,28),fill=(18,20,22)); d.text((x,490),hexv,font=font(R,26),fill=(70,78,84)); x+=220
wave(d,640,1520,640,amp=34,width=8)
d.text((640,720),"Black pick. Cyan waveform. Clean grey glass.",font=font(B,36),fill=(18,20,22))
d.text((80,880),"Icon: matte black guitar pick, single cyan tuning waveform, light grey glass. No text in icon.",font=font(R,30),fill=(70,78,84))
save(im.convert("RGB"),f"{ROOT}/docs/branding/brand-board.png")
