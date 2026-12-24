from PIL import Image,ImageDraw
from pathlib import Path
import plistlib
p=Path('Luma')
im=Image.new('RGB',(1024,1024),'#0a0d13');d=ImageDraw.Draw(im)
for i in range(744,0,-4):
 k=(1-i/744)**2
 d.ellipse((480-i,420-i,480+i,420+i),fill=(int(10+38*k),int(13+35*k),int(19+34*k)))
a=Image.new('RGB',im.size);g=ImageDraw.Draw(a)
for r in range(1024):g.line((0,r,1023,r),fill=(255,232-int(105*r/1024),164-int(97*r/1024)))
mask=Image.new('L',im.size);s=ImageDraw.Draw(mask)
s.polygon([(235,535),(235,249),(237,223),(246,203),(260,189),(284,177),(308,176),(337,182),(821,435),(844,450),(860,474),(865,498),(861,523),(846,545),(825,561),(332,829),(310,838),(286,839),(263,832),(247,818),(238,797),(235,772),(235,680),(644,476)],255)
s.polygon([(152,639),(432,571),(152,725)],255)
im.paste(a,mask=mask)
im.save(p/'Icon.png')
for n,f in [(120,'AppIcon60x60@2x'),(180,'AppIcon60x60@3x'),(152,'AppIcon76x76@2x'),(167,'AppIcon83.5x83.5@2x')]:im.resize((n,n),Image.Resampling.LANCZOS).save(p/(f+'.png'))
pl=dict(CFBundleIdentifier='studio.luma.yingyu.xs.beta',CFBundleExecutable='Luma',CFBundleInfoDictionaryVersion='6.0',CFBundleName='Luma',CFBundleDisplayName='映屿',CFBundleDevelopmentRegion='zh_CN',CFBundlePackageType='APPL',CFBundleShortVersionString='0.11.70',CFBundleVersion='111',MinimumOSVersion='16.0',UIDeviceFamily=[1,2],CFBundleSupportedPlatforms=['iPhoneOS'],LSRequiresIPhoneOS=True,UIRequiredDeviceCapabilities=['arm64'],UILaunchScreen={},UIUserInterfaceStyle='Dark',UIApplicationSceneManifest={'UIApplicationSupportsMultipleScenes':False,'UISceneConfigurations':{'UIWindowSceneSessionRoleApplication':[{'UISceneConfigurationName':'Default','UISceneDelegateClassName':'LumaScene'}]}},UISupportedInterfaceOrientations=['UIInterfaceOrientationPortrait','UIInterfaceOrientationLandscapeLeft','UIInterfaceOrientationLandscapeRight'],CFBundleIcons={'CFBundlePrimaryIcon':{'CFBundleIconFiles':['AppIcon60x60']}},CFBundleIconFiles=['AppIcon60x60','AppIcon76x76','AppIcon83.5x83.5'])
pl['CFBundleIcons~ipad']={'CFBundlePrimaryIcon':{'CFBundleIconFiles':pl['CFBundleIconFiles']}}
pl['UISupportedInterfaceOrientations~ipad']=pl['UISupportedInterfaceOrientations']+['UIInterfaceOrientationPortraitUpsideDown']
pl['NSAppTransportSecurity']={'NSAllowsArbitraryLoads':True}
pl['NSLocalNetworkUsageDescription']='用于连接你填写的局域网 Emby 或 Jellyfin 服务器，并浏览和播放私人媒体库。'
(p/'Info.plist').write_bytes(plistlib.dumps(pl,sort_keys=False))
