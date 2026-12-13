# Native SKY release rules. Add narrowly scoped keep rules only when a tested
# reflection/serialization boundary requires them. Never disable minification
# globally merely to hide an unresolved release-build problem.

# JNI looks up these exported native methods by their exact JVM class/method names.
-keep class com.sky.messenger.nativeapp.crypto.OpaqueNative { *; }
