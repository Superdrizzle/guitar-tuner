package com.superdrizzle.guitartuner;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.ArrayList;
import java.util.List;

// Minimal share provider (no AndroidX dependency in this app).
// Serves ONLY files inside the app's GuitarTuner save folders, so a
// take saved on legacy Android (API 26-28, plain file) can be shared
// through a content:// URI with a read grant instead of a file://
// URI, which modern Android rejects. Path traversal outside those
// folders is refused.
public class FileShareProvider extends ContentProvider {

    public static Uri uriFor(File file) {
        return new Uri.Builder()
                .scheme("content")
                .authority("com.superdrizzle.guitartuner.fileprovider")
                .appendPath(file.getAbsolutePath())
                .build();
    }

    private List<File> allowedRoots() {
        List<File> roots = new ArrayList<>();
        try {
            String[] dirs = {
                    Environment.DIRECTORY_MUSIC,
                    Environment.DIRECTORY_MOVIES,
                    Environment.DIRECTORY_DOWNLOADS
            };
            for (String d : dirs) {
                File pub = Environment.getExternalStoragePublicDirectory(d);
                if (pub != null) roots.add(new File(pub, "GuitarTuner"));
                File app = getContext() == null ? null
                        : getContext().getExternalFilesDir(d);
                if (app != null) roots.add(app);
            }
            if (getContext() != null && getContext().getExternalFilesDir(null) != null) {
                roots.add(getContext().getExternalFilesDir(null));
            }
        } catch (Throwable ignored) {
        }
        return roots;
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        try {
            String path = uri.getPath();
            if (path == null) throw new FileNotFoundException("no path");
            File file = new File(path).getCanonicalFile();
            for (File root : allowedRoots()) {
                String rootPath = root.getCanonicalPath();
                if (file.getPath().equals(rootPath)
                        || file.getPath().startsWith(rootPath + File.separator)) {
                    return file;
                }
            }
        } catch (FileNotFoundException e) {
            throw e;
        } catch (Throwable e) {
            throw new FileNotFoundException(String.valueOf(e));
        }
        throw new FileNotFoundException("outside GuitarTuner folders");
    }

    @Override public boolean onCreate() { return true; }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode)
            throws FileNotFoundException {
        File file = resolve(uri);
        if (!file.isFile()) throw new FileNotFoundException(file.getPath());
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public String getType(Uri uri) {
        try {
            String name = resolve(uri).getName();
            int dot = name.lastIndexOf('.');
            if (dot >= 0) {
                String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                        name.substring(dot + 1).toLowerCase());
                if (type != null) return type;
            }
        } catch (Throwable ignored) {
        }
        return "application/octet-stream";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        MatrixCursor cursor = new MatrixCursor(
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        try {
            File file = resolve(uri);
            cursor.addRow(new Object[]{file.getName(), file.length()});
        } catch (Throwable ignored) {
        }
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
