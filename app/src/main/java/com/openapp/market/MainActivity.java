package com.openapp.market;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.InputStream;

public class MainActivity extends Activity {
    private WebView webView;
    private DownloadManager downloadManager;
    private final Handler handler = new Handler();
    private long activeDownloadId = -1L, lastCompletedDownloadId = -1L;
    private String lastUrl = "", lastName = "Open App download", lastFileName = "download.apk";
    private boolean pendingInstall = false, polling = false;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        downloadManager = (DownloadManager)getSystemService(DOWNLOAD_SERVICE);
        android.content.SharedPreferences prefs = getSharedPreferences("openapp_downloads", MODE_PRIVATE);
        activeDownloadId = prefs.getLong("active_id", -1L);
        lastCompletedDownloadId = prefs.getLong("completed_id", -1L);
        webView = new WebView(this);
        setContentView(webView);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true); s.setAllowContentAccess(true); s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.setWebChromeClient(new WebChromeClient());
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 401);
        webView.addJavascriptInterface(new OpenAppBridge(), "OpenAppNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u=r.getUrl(); String scheme=u.getScheme()==null?"":u.getScheme().toLowerCase();
                return !("file".equals(scheme) && u.toString().startsWith("file:///android_asset/"));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v,String url) {
                Uri u=Uri.parse(url); String scheme=u.getScheme()==null?"":u.getScheme().toLowerCase();
                return !("file".equals(scheme) && url.startsWith("file:///android_asset/"));
            }
        });
        if(state==null) webView.loadUrl("file:///android_asset/index.html"); else webView.restoreState(state);
    }
    @Override protected void onResume(){super.onResume();if(pendingInstall&&canInstallPackages()){pendingInstall=false;installLastApk();}if(activeDownloadId>0)startPolling();}
    @Override protected void onPause(){super.onPause();}
    @Override protected void onSaveInstanceState(Bundle out){super.onSaveInstanceState(out);if(webView!=null)webView.saveState(out);}
    @Override public void onBackPressed(){webView.evaluateJavascript("window.handleBackPress ? window.handleBackPress() : false",v->{if(!"true".equals(v))finish();});}
    private void js(String e){runOnUiThread(()->{if(webView!=null)webView.evaluateJavascript(e,null);});}
    private void progress(int p,double loaded,double total,long eta,boolean done){js("if(window.onNativeDlProgress)window.onNativeDlProgress("+p+","+loaded+","+total+","+eta+","+done+");");}
    private void error(String t,String m){js("if(window.onNativeDlError)window.onNativeDlError("+JSONObject.quote(t)+","+JSONObject.quote(m)+",null);");}
    private boolean canInstallPackages(){return Build.VERSION.SDK_INT<26||getPackageManager().canRequestPackageInstalls();}
    private String safeFileName(String n){String x=(n==null?"download.apk":n).replaceAll("[^A-Za-z0-9._-]","_");return x.toLowerCase().endsWith(".apk")?x:x+".apk";}
    private void enqueueDownload(String url,String name,String fileName){
        try{
            if(activeDownloadId>0)downloadManager.remove(activeDownloadId);
            lastUrl=url;lastName=name;lastFileName=safeFileName(fileName);
            DownloadManager.Request q=new DownloadManager.Request(Uri.parse(url));
            q.setTitle(name);q.setDescription("Downloading with Open App");q.setMimeType("application/vnd.android.package-archive");
            q.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            q.setAllowedOverMetered(true);q.setAllowedOverRoaming(true);
            q.setDestinationInExternalFilesDir(this,Environment.DIRECTORY_DOWNLOADS,lastFileName);
            activeDownloadId=downloadManager.enqueue(q);
            getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("active_id",activeDownloadId).putLong("completed_id",-1L).apply();
            lastCompletedDownloadId=-1L;progress(0,0,0,0,false);startPolling();
        }catch(Exception e){error("شروع دانلود ناموفق بود","لینک دریافت معتبر نیست یا دسترسی دانلود فراهم نشد.");}
    }
    private void startPolling(){if(polling||activeDownloadId<=0)return;polling=true;handler.post(pollRunnable);}
    private final Runnable pollRunnable=new Runnable(){@Override public void run(){
        if(activeDownloadId<=0){polling=false;return;} Cursor c=null;
        try{
            c=downloadManager.query(new DownloadManager.Query().setFilterById(activeDownloadId));
            if(c==null||!c.moveToFirst()){polling=false;return;}
            int status=c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            long bytes=c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            long total=c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            double lm=bytes/1048576.0,tm=total>0?total/1048576.0:0;
            if(status==DownloadManager.STATUS_SUCCESSFUL){
                lastCompletedDownloadId=activeDownloadId;getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("completed_id",lastCompletedDownloadId).putLong("active_id",-1L).apply();
                activeDownloadId=-1L;polling=false;progress(100,lm,tm,0,true);return;
            }else if(status==DownloadManager.STATUS_FAILED){
                int reason=c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));activeDownloadId=-1L;
                getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("active_id",-1L).apply();polling=false;
                error("دانلود کامل نشد","مدیریت دانلود اندروید فایل را دریافت نکرد (کد خطا: "+reason+").");return;
            }else{int pct=total>0?(int)Math.min(99,(bytes*100L)/total):0;progress(pct,lm,tm,0,false);}
        }catch(Exception e){polling=false;error("خطا در پیگیری دانلود","وضعیت دانلود قابل خواندن نیست.");return;}
        finally{if(c!=null)c.close();}
        handler.postDelayed(this,700);
    }};
    private void pauseDownload(){if(activeDownloadId>0){downloadManager.remove(activeDownloadId);activeDownloadId=-1L;getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("active_id",-1L).apply();polling=false;handler.removeCallbacks(pollRunnable);Toast.makeText(this,"دانلود متوقف شد؛ ادامه از ابتدا دریافت می‌شود.",Toast.LENGTH_LONG).show();}}
    private void resumeDownload(){if(!lastUrl.isEmpty())enqueueDownload(lastUrl,lastName,lastFileName);}
    private void cancelDownload(){if(activeDownloadId>0)downloadManager.remove(activeDownloadId);activeDownloadId=-1L;getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("active_id",-1L).apply();polling=false;handler.removeCallbacks(pollRunnable);}
    private void installLastApk(){
        long id=lastCompletedDownloadId;if(id<=0){Toast.makeText(this,"فایل آماده نصب پیدا نشد.",Toast.LENGTH_SHORT).show();return;}
        if(!canInstallPackages()){pendingInstall=true;startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName())));Toast.makeText(this,"اجازه نصب برنامه از Open App را فعال کنید و برگردید.",Toast.LENGTH_LONG).show();return;}
        Uri apk=downloadManager.getUriForDownloadedFile(id);if(apk==null){Toast.makeText(this,"فایل APK در دسترس نیست؛ دوباره دانلود کنید.",Toast.LENGTH_LONG).show();return;}
        try(InputStream in=getContentResolver().openInputStream(apk)){
            if(in==null)throw new IllegalStateException("No APK stream");byte[] h=new byte[4];
            if(in.read(h)!=4||h[0]!='P'||h[1]!='K'){downloadManager.remove(id);lastCompletedDownloadId=-1L;getSharedPreferences("openapp_downloads",MODE_PRIVATE).edit().putLong("completed_id",-1L).apply();Toast.makeText(this,"فایل دریافتی APK معتبر نیست.",Toast.LENGTH_LONG).show();return;}
            Intent i=new Intent(Intent.ACTION_VIEW);i.setDataAndType(apk,"application/vnd.android.package-archive");i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_ACTIVITY_NEW_TASK);startActivity(i);
        }catch(Exception e){Toast.makeText(this,"نصب‌کننده اندروید باز نشد.",Toast.LENGTH_LONG).show();}
    }
    public class OpenAppBridge {
        @JavascriptInterface public void openExternal(String url){
            if(url==null||!url.startsWith("https://")){error("پیوند نامعتبر","فقط پیوند امن HTTPS باز می‌شود.");return;}
            runOnUiThread(()->{
                try{
                    Intent intent=new Intent(Intent.ACTION_VIEW,Uri.parse(url));
                    startActivity(intent);
                }catch(Exception e){
                    Toast.makeText(MainActivity.this,"برنامه‌ای برای باز کردن این پیوند پیدا نشد.",Toast.LENGTH_LONG).show();
                }
            });
        }
        @JavascriptInterface public boolean isReady(){return downloadManager!=null;}
        @JavascriptInterface public void downloadAndInstall(String url,String name,String fileName){
            if(url==null||!url.startsWith("https://")){error("لینک ناامن","برای دریافت APK فقط لینک HTTPS پذیرفته می‌شود.");return;}
            runOnUiThread(()->enqueueDownload(url,name==null?"App download":name,fileName));
        }
        @JavascriptInterface public void installLastApk(String f){runOnUiThread(()->MainActivity.this.installLastApk());}
        @JavascriptInterface public void pauseDownload(){runOnUiThread(()->pauseDownload());}
        @JavascriptInterface public void resumeDownload(){runOnUiThread(()->resumeDownload());}
        @JavascriptInterface public void cancelDownload(){runOnUiThread(()->cancelDownload());}
    }
}
