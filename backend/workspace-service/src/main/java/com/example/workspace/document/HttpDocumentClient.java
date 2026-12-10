package com.example.workspace.document;

import com.example.workspace.directory.ServiceTokenIssuer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.time.Duration;

@Component
public class HttpDocumentClient implements DocumentClient {
    private final RestClient http;
    private final ServiceTokenIssuer tokens;

    public HttpDocumentClient(@Value("${document.service.url}") String baseUrl, ServiceTokenIssuer tokens) {
        SimpleClientHttpRequestFactory requests = new SimpleClientHttpRequestFactory();
        requests.setConnectTimeout(Duration.ofSeconds(2));
        requests.setReadTimeout(Duration.ofSeconds(10));
        this.http = RestClient.builder().baseUrl(baseUrl).requestFactory(requests).build();
        this.tokens = tokens;
    }

    @Override
    public void deleteAllIn(Long workspaceId, String actingUserId) {
        try {
            http.delete().uri("/api/workspaces/{id}/documents", workspaceId)
                    .header("Authorization", "Bearer " + tokens.issueFor(actingUserId))
                    .retrieve().toBodilessEntity();
        } catch (RestClientException e) {
            throw new DocumentServiceUnavailableException("Document service is unavailable", e);
        }
    }
}
