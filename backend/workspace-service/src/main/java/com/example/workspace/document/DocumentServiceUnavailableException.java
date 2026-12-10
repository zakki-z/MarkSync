package com.example.workspace.document;

public class DocumentServiceUnavailableException extends RuntimeException {
    public DocumentServiceUnavailableException(String message, Throwable cause) {
        super(message, cause);
    }
}
