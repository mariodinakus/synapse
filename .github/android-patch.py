# Adjust the generated Android project: Background Runner's JS engine library, and drop location
# permissions the plugin declares (SYNAPSE only uses its notifications and network APIs).
import re
g = "android/app/build.gradle"
s = open(g).read()
old = "dirs '../capacitor-cordova-android-plugins/src/main/libs', 'libs'"
assert old in s, "flatDir line not found"
s = s.replace(old, old + "\n        dirs '../../node_modules/@capacitor/background-runner/android/src/main/libs', 'libs'")
open(g, "w").write(s)

m = "android/app/src/main/AndroidManifest.xml"
s = open(m).read()
if "xmlns:tools" not in s:
    s = s.replace("<manifest ", '<manifest xmlns:tools="http://schemas.android.com/tools" ', 1)
rm = "".join(f'\n    <uses-permission android:name="android.permission.{p}" tools:node="remove" />'
             for p in ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION", "ACCESS_BACKGROUND_LOCATION"])
s = s.replace('<uses-permission android:name="android.permission.INTERNET" />',
              '<uses-permission android:name="android.permission.INTERNET" />' + rm, 1)
open(m, "w").write(s)
print("patched")
